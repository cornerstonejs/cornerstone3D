import {
  cache,
  Enums,
  imageLoader,
  ProgressiveRetrieveImages,
} from '@cornerstonejs/core';
import createImage from '../imageLoader/createImage';
import { getOptions, setOptions } from '../imageLoader/internal/options';
import loadImage from '../imageLoader/wadors/loadImage';
import type { CornerstoneWadoRsLoaderOptions } from '../imageLoader/wadors/loadImage';

// The requests are the subject, so the frame is not decoded.
jest.mock('../imageLoader/createImage', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const { ImageQualityStatus } = Enums;
const HTJ2K = '1.2.840.10008.1.2.4.202';
const frame = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
const imageId = 'wadors:https://server/instances/1/frames/1';
const requests: { url: string; headers: Record<string, string> }[] = [];

/** How the server answers. */
const server = {
  contentType: 'application/octet-stream',
  /** Gives the whole length in Content-Length and in Content-Range. */
  sendsLength: true,
  /** The number of pieces in which a body arrives. */
  pieces: 1,
  /** Whether an empty piece comes before the others. */
  startsEmpty: false,
  /** The bytes of the frame. */
  content: frame,
  /** What separates the parts of a multipart answer. A server can change it. */
  boundary: 'part',
  /** A response that loses its closing multipart delimiter. */
  missingBoundary: false,
  /** Returns a full response despite a Range header. */
  ignoresRange: false,
  /** Lets a page of another origin read Content-Range. */
  exposesRange: true,
  /** The status of each answer, when it is an error. */
  errors: [] as number[],
  /** Breaks the connection after this piece. */
  breaksAfter: Infinity,
};

/** A server that gives the frame, whole or by byte range. */
async function serveFrame(url: string, { headers }) {
  requests.push({ url, headers: { ...headers } });

  const [, first, last] =
    /bytes=(\d+)-(\d*)/.exec(
      server.ignoresRange ? '' : (headers.Range ?? '')
    ) ?? [];
  const content = server.contentType.startsWith('multipart')
    ? multipart(server.content)
    : server.content;
  const body = first
    ? content.slice(Number(first), last ? Number(last) + 1 : undefined)
    : content;
  const error =
    server.errors.shift() || (Number(first) >= content.length && 416);

  if (error) {
    return {
      status: error,
      headers: new Map([['content-type', 'text/html']]),
      arrayBuffer: async () => new TextEncoder().encode('<html>').buffer,
    };
  }

  const responseHeaders = new Map([['content-type', server.contentType]]);

  if (server.sendsLength) {
    responseHeaders.set('content-length', `${body.length}`);
  }
  if (first && server.exposesRange) {
    responseHeaders.set(
      'content-range',
      `bytes ${first}-${Number(first) + body.length - 1}/${
        server.sendsLength ? content.length : '*'
      }`
    );
  }

  let readsAfterEnd = 0;
  const size = Math.ceil(body.length / server.pieces);
  const chunks = Array.from({ length: server.pieces }, (_, i) =>
    body.slice(i * size, (i + 1) * size)
  );

  if (server.startsEmpty) {
    chunks.unshift(new Uint8Array(0));
  }

  return {
    status: first ? 206 : 200,
    headers: {
      get: (name: string) => responseHeaders.get(name.toLowerCase()) ?? null,
    },
    arrayBuffer: async () => body.slice().buffer,
    body: {
      getReader: () => ({
        read: async () => {
          // A loop over a stream that ended would never let the test finish.
          if (!chunks.length && ++readsAfterEnd > 10) {
            throw new Error('read on after the end');
          }
          if (server.pieces - chunks.length >= server.breaksAfter) {
            throw new Error('connection lost');
          }
          return { done: !chunks.length, value: chunks.shift() };
        },
      }),
    },
  };
}

function multipart(content: Uint8Array) {
  const bytes = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

  return Uint8Array.from([
    ...bytes(
      `--${server.boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`
    ),
    ...content,
    ...bytes(server.missingBoundary ? '' : `\r\n--${server.boundary}--`),
  ]);
}

function load(retrieveOptions: Record<string, unknown>) {
  return loadImage(imageId, {
    retrieveOptions,
  } as CornerstoneWadoRsLoaderOptions).promise;
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  requests.length = 0;
  Object.assign(server, {
    contentType: 'application/octet-stream',
    sendsLength: true,
    pieces: 1,
    startsEmpty: false,
    content: frame,
    boundary: 'part',
    missingBoundary: false,
    ignoresRange: false,
    exposesRange: true,
    errors: [],
    breaksAfter: Infinity,
  });
  globalThis.fetch = serveFrame as unknown as typeof fetch;
  (createImage as jest.Mock).mockImplementation(async (id, pixelData) => ({
    imageId: id,
    pixelData,
  }));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('the Accept header of a wadors request', () => {
  // A media type inside a parameter holds a slash, which RFC 2045 allows in a
  // quoted value only. Strict servers answer 406 without the quotes.
  it.each([
    ['streaming', { streaming: true }],
    ['byte range', { rangeIndex: -1 }],
  ])('quotes the media type for a %s request', async (_, retrieveOptions) => {
    await load(retrieveOptions);

    expect(requests).toHaveLength(1);
    expect(requests[0].headers.Accept).toBe(
      'multipart/related; type="application/octet-stream"; transfer-syntax=*'
    );
  });
});

/** The bytes that each decode of the frame got. */
const decoded = () =>
  (createImage as jest.Mock).mock.calls.map(([, pixelData]) => pixelData);

describe('a frame that arrives in pieces', () => {
  const streaming = { streaming: true, initialChunkSize: 100, chunkSize: 100 };

  // The first piece of a native frame was drawn as the whole frame, and the
  // image stayed black, also after the last byte.
  it.each([
    ['one part with a length', 'application/octet-stream', true],
    ['one part without a length', 'application/octet-stream', false],
    ['multipart with a length', 'multipart/related; boundary=part', true],
    ['multipart without a length', 'multipart/related; boundary=part', false],
  ])(
    'decodes a native frame once, when it is complete: %s',
    async (_, contentType, sendsLength) => {
      Object.assign(server, { contentType, sendsLength, pieces: 2 });

      const image = await load(streaming);

      expect(decoded().map((bytes) => Array.from(bytes))).toEqual([
        Array.from(frame),
      ]);
      expect(image).toMatchObject({
        imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
      });
    }
  );

  it('refines an HTJ2K frame that is sent as one part', async () => {
    server.contentType = `application/octet-stream; transfer-syntax=${HTJ2K}`;
    server.pieces = 2;

    const image = await load({ ...streaming, decodeLevel: 0 });

    expect(decoded().map(({ length }) => length)).toEqual([500, 1000]);
    expect(image).toMatchObject({
      imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
    });
  });
});

describe('a stream that fails', () => {
  const { errorInterceptor } = getOptions();

  afterEach(() => setOptions({ errorInterceptor }));

  it('fails its load, and leaves no unhandled rejection', async () => {
    server.errors = [503];

    await expect(load({ streaming: true })).rejects.toThrow('503');
    // Jest fails a test in which a rejection stays unhandled.
    await new Promise((resolve) => setTimeout(resolve));
  });

  it.each([[401], [404], [500]])(
    'gives status %d to the load and to errorInterceptor',
    async (status) => {
      const intercepted = jest.fn();
      setOptions({ errorInterceptor: intercepted });
      server.errors = [status];

      await expect(load({ streaming: true })).rejects.toMatchObject({ status });
      expect(intercepted.mock.calls).toEqual([
        [expect.objectContaining({ message: 'request failed', status })],
      ]);
    }
  );
});

describe('a stream that breaks', () => {
  const streaming = { streaming: true, initialChunkSize: 100, decodeLevel: 0 };
  const listener = {
    successCallback: jest.fn(),
    errorCallback: jest.fn(),
    getLoaderImageOptions: () => ({}),
  };

  /** Decodes for a while, so that the connection breaks meanwhile. */
  function decodeFor(ms: number) {
    (createImage as jest.Mock).mockImplementation(async (id, pixelData) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { imageId: id, pixelData, sizeInBytes: pixelData.length };
    });
  }

  beforeEach(() => {
    server.contentType = `application/octet-stream; transfer-syntax=${HTJ2K}`;
    server.pieces = 2;
    server.breaksAfter = 1;
    imageLoader.registerImageLoader('wadors', loadImage as never);
  });

  afterEach(() => cache.purgeCache());

  // The load ended with the partial image as if it were the whole one.
  it.each([
    ['a part is decoded', 20],
    ['nothing is decoded', 0],
  ])('fails the load while %s', async (_, ms) => {
    decodeFor(ms);

    await expect(load(streaming)).rejects.toThrow('connection lost');
    expect(decoded().map(({ length }) => length)).toEqual([500]);
  });

  it('leaves no image in the cache, so the next load asks again', async () => {
    decodeFor(20);
    const loadAndCache = () =>
      imageLoader.loadAndCacheImage(imageId, {
        retrieveOptions: streaming,
      } as never);

    await expect(loadAndCache()).rejects.toThrow('connection lost');
    expect(cache.getImage(imageId)).toBeUndefined();

    server.breaksAfter = Infinity;
    expect(await loadAndCache()).toMatchObject({
      imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
    });
    expect(requests).toHaveLength(2);
  });

  it('is a failure to a viewport, which has shown the part', async () => {
    decodeFor(20);

    await ProgressiveRetrieveImages.createProgressive({
      stages: [{ id: 'only', retrieveType: 'only' }],
      retrieveOptions: { only: streaming },
    }).loadImages([imageId], listener);

    expect(
      listener.successCallback.mock.calls.map(([, image]) => image)
    ).toEqual([
      expect.objectContaining({
        imageQualityStatus: ImageQualityStatus.LOSSY,
        imageQualityPending: true,
      }),
    ]);
    expect(listener.errorCallback.mock.calls).toEqual([
      [imageId, true, expect.objectContaining({ message: 'connection lost' })],
    ]);
  });

  it('goes on with the next stage of a staged load', async () => {
    decodeFor(20);

    await ProgressiveRetrieveImages.createProgressive({
      stages: [
        { id: 'lossy', retrieveType: 'lossy' },
        { id: 'full', retrieveType: 'full' },
      ],
      retrieveOptions: { lossy: streaming, full: { rangeIndex: -1 } },
    }).loadImages([imageId], listener);

    expect(
      listener.successCallback.mock.calls.map(
        ([, image]) => image.imageQualityStatus
      )
    ).toEqual([ImageQualityStatus.LOSSY, ImageQualityStatus.FULL_RESOLUTION]);
    expect(listener.errorCallback.mock.calls).toEqual([
      [imageId, false, expect.objectContaining({ message: 'connection lost' })],
    ]);
    expect(cache.getImageQuality(imageId)).toBe(
      ImageQualityStatus.FULL_RESOLUTION
    );
  });
});

describe('a stream for a frame that was streamed before', () => {
  // A retry and a later stage of a load use the same options again.
  it.each([
    ['ended, without a length', Infinity, false],
    ['ended, with a length', Infinity, true],
    ['broke, without a length', 2, false],
    ['broke, with a length', 2, true],
  ])(
    'ends at the boundary of its own answer, when the one before %s',
    async (_, breaksAfter, sendsLength) => {
      const options = {
        retrieveOptions: {
          streaming: true,
          initialChunkSize: 100,
          chunkSize: 100,
        },
      } as CornerstoneWadoRsLoaderOptions;
      Object.assign(server, {
        contentType: 'multipart/related; type="application/octet-stream"',
        sendsLength,
        pieces: 4,
        breaksAfter,
      });
      await loadImage(imageId, options).promise.catch(() => undefined);

      Object.assign(server, {
        boundary: 'the-next-one',
        breaksAfter: Infinity,
      });
      await loadImage(imageId, options).promise;

      expect(Array.from(decoded().at(-1))).toEqual(Array.from(frame));
    }
  );
});

describe('a stream without a frame', () => {
  const { errorInterceptor } = getOptions();

  afterEach(() => setOptions({ errorInterceptor }));

  it.each([
    ['has no piece, with a length', 0, true],
    ['has no piece, without a length', 0, false],
    ['has an empty piece, with a length', 1, true],
    ['has an empty piece, without a length', 1, false],
  ])('fails the load when it %s', async (_, pieces, sendsLength) => {
    const intercepted = jest.fn();
    setOptions({ errorInterceptor: intercepted });
    Object.assign(server, { content: new Uint8Array(0), pieces, sendsLength });

    await expect(load({ streaming: true })).rejects.toThrow(
      `Done but no image frame available ${imageId}`
    );
    expect(intercepted).toHaveBeenCalledTimes(1);
    expect(decoded()).toEqual([]);
  });

  it('is told from one whose first piece is empty', async () => {
    Object.assign(server, { startsEmpty: true, sendsLength: false });

    await load({ streaming: true });

    expect(decoded().map(({ length }) => length)).toEqual([1000]);
  });
});

describe('a frame that is asked for by byte range', () => {
  /** Runs the stages of a frame. Each one goes on from the bytes before it. */
  async function loadStages(...stages: Record<string, unknown>[]) {
    const images = [];
    let streamingData;

    for (const retrieveOptions of stages) {
      const options = {
        retrieveOptions,
        streamingData,
      } as CornerstoneWadoRsLoaderOptions;

      images.push(await loadImage(imageId, options).promise);
      ({ streamingData } = options);
    }

    return images;
  }

  const first = { rangeIndex: 0, initialChunkSize: 400, chunkSize: 400 };
  const last = { rangeIndex: -1 };

  it.each([
    ['application/octet-stream', 1],
    ['application/octet-stream', 5],
    ['multipart/related; boundary=part', 1],
    ['multipart/related; boundary=part', 5],
  ])(
    'starts a full stream after a range from byte zero (%s, %d pieces)',
    async (contentType, pieces) => {
      Object.assign(server, { contentType, pieces });
      const [, image] = await loadStages(first, { streaming: true });

      expect(requests.map(({ headers }) => headers.Range)).toEqual([
        'bytes=0-399',
        undefined,
      ]);
      expect(decoded()).toEqual([frame]);
      expect(image.imageQualityStatus).toBe(ImageQualityStatus.FULL_RESOLUTION);
    }
  );

  it('replaces earlier ranges if the server returns a full response to a range request', async () => {
    const options = { retrieveOptions: first };
    await loadImage(imageId, options as never).promise;
    // The server ignores Range and sends HTTP 200 with the whole frame.
    server.ignoresRange = true;
    const image = await loadImage(imageId, {
      ...options,
      retrieveOptions: last,
    } as never).promise;

    expect(requests[1].headers.Range).toBe('bytes=400-');
    expect(decoded()).toEqual([frame]);
    expect(image.imageQualityStatus).toBe(ImageQualityStatus.FULL_RESOLUTION);
  });

  it.each([{ streaming: true }, last])(
    'rejects a multipart response without its closing boundary even at the declared length (%j)',
    async (retrieveOptions) => {
      Object.assign(server, {
        contentType: 'multipart/related; boundary=part',
        missingBoundary: true,
      });

      await expect(load(retrieveOptions)).rejects.toThrow(
        'terminating boundary not found'
      );
      expect(decoded()).toEqual([]);
    }
  );

  it.each([
    ['one part with a length', 'application/octet-stream', true],
    ['one part without a length', 'application/octet-stream', false],
    ['multipart with a length', 'multipart/related; boundary=part', true],
    ['multipart without a length', 'multipart/related; boundary=part', false],
  ])(
    'decodes a native frame once, after its last range: %s',
    async (_, contentType, sendsLength) => {
      Object.assign(server, { contentType, sendsLength });

      const [partial, full] = await loadStages(first, last);

      expect(requests.map(({ headers }) => headers.Range)).toEqual([
        'bytes=0-399',
        'bytes=400-',
      ]);
      expect(partial).toBeUndefined();
      expect(decoded().map((bytes) => Array.from(bytes))).toEqual([
        Array.from(frame),
      ]);
      expect(full).toMatchObject({
        imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
      });
    }
  );

  it('decodes a native frame that the first range holds whole', async () => {
    const [image] = await loadStages({ ...first, initialChunkSize: 4000 });

    expect(decoded().map(({ length }) => length)).toEqual([1000]);
    expect(image).toMatchObject({
      imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
    });
  });

  // The page of an error was decoded as pixels.
  it.each([[401], [404], [500]])(
    'fails the load with status %d and decodes nothing',
    async (status) => {
      const { errorInterceptor } = getOptions();
      const intercepted = jest.fn();
      setOptions({ errorInterceptor: intercepted });
      server.errors = [status];

      await expect(loadStages(last)).rejects.toMatchObject({
        status,
        message: expect.stringContaining(`${status}`),
      });
      setOptions({ errorInterceptor });

      expect(decoded()).toEqual([]);
      expect(intercepted).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'request failed', status })
      );
    }
  );

  it('goes on from the bytes received after a range that failed', async () => {
    server.errors = [0, 503];
    const options = { retrieveOptions: first, streamingData: undefined };
    const loadRange = (retrieveOptions) =>
      loadImage(imageId, Object.assign(options, { retrieveOptions }) as never)
        .promise;

    await loadRange(first);
    await expect(loadRange(last)).rejects.toMatchObject({ status: 503 });
    await loadRange(last);

    expect(requests.map(({ headers }) => headers.Range)).toEqual([
      'bytes=0-399',
      'bytes=400-',
      'bytes=400-',
    ]);
    expect(decoded().map((bytes) => Array.from(bytes))).toEqual([
      Array.from(frame),
    ]);
  });

  // Without the length, only the 416 of the next range tells that the frame
  // was complete.
  it('is complete when no byte follows the range before', async () => {
    server.exposesRange = false;

    const [, image] = await loadStages(
      { ...first, initialChunkSize: 1000 },
      last
    );

    expect(requests.map(({ headers }) => headers.Range)).toEqual([
      'bytes=0-999',
      'bytes=1000-',
    ]);
    expect(decoded().map((bytes) => Array.from(bytes))).toEqual([
      Array.from(frame),
    ]);
    expect(image).toMatchObject({
      imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
    });
  });

  it('shows a part of an HTJ2K frame, and then the frame', async () => {
    server.contentType = `application/octet-stream; transfer-syntax=${HTJ2K}`;

    const images = await loadStages(first, last);

    expect(decoded().map(({ length }) => length)).toEqual([400, 1000]);
    expect(images.map(({ imageQualityStatus }) => imageQualityStatus)).toEqual([
      ImageQualityStatus.SUBRESOLUTION,
      ImageQualityStatus.FULL_RESOLUTION,
    ]);
  });
});

describe('the headers of beforeSend', () => {
  const { beforeSend, errorInterceptor } = getOptions();
  const token = { Authorization: 'Bearer token' };
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));

  afterEach(() => setOptions({ beforeSend, errorInterceptor }));

  it.each([
    ['at once', () => token],
    ['later', () => wait().then(() => token)],
  ])('go with a byte range request, given %s', async (_, answer) => {
    const askForHeaders = jest.fn(answer);
    setOptions({ beforeSend: askForHeaders });

    await load({ rangeIndex: 0, initialChunkSize: 400 });

    expect(requests.map(({ headers }) => headers)).toEqual([
      expect.objectContaining({ ...token, Range: 'bytes=0-399' }),
    ]);
    expect(askForHeaders).toHaveBeenCalledWith(
      null,
      imageId,
      expect.objectContaining({ Accept: expect.any(String) }),
      {}
    );
  });

  it.each([
    [
      'throws',
      () => {
        throw new Error('no session');
      },
    ],
    ['rejects', () => Promise.reject(new Error('no session'))],
  ])('fail the byte range request when beforeSend %s', async (_, answer) => {
    const intercepted = jest.fn();
    setOptions({ beforeSend: answer, errorInterceptor: intercepted });

    await expect(load({ rangeIndex: 0 })).rejects.toThrow('no session');
    expect(requests).toEqual([]);
    expect(intercepted).toHaveBeenCalledTimes(1);
  });
});
