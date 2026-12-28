import { Enums } from '@cornerstonejs/core';
import createImage from '../imageLoader/createImage';
import { internal } from '../imageLoader/internal/index';
import getPixelData from '../imageLoader/wadors/getPixelData';
import loadImage from '../imageLoader/wadors/loadImage';
import type { CornerstoneWadoRsLoaderOptions } from '../imageLoader/wadors/loadImage';

/**
 * The bytes that a streamed frame gives to its decodes and to an application,
 * whatever the pieces in which the response arrives, and the work that they take:
 * each byte is copied and searched a few times, and not again with each piece
 * after it.
 */

// The bytes are the subject, so the frame is not decoded.
jest.mock('../imageLoader/createImage', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const { FULL_RESOLUTION, LOSSY } = Enums.ImageQualityStatus;
const HTJ2K = '1.2.840.10008.1.2.4.202';
const BOUNDARY = 'part-7f3a';
const originalFetch = globalThis.fetch;

/** A body in pieces, its type and the length that the server tells. */
interface Answer {
  contentType: string;
  pieces: Uint8Array[];
  length?: number;
  /** The connection breaks off after the pieces. */
  breaksOff?: boolean;
}

let answers: Map<string, Answer>;
let ranges: (string | undefined)[];

/** What each decode got: the bytes as they were then, and the array itself. */
let decoded: { id: string; bytes: number[]; pixelData: Uint8Array }[];

const bytesOf = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const join = (...parts: Uint8Array[]) =>
  Uint8Array.from(parts.flatMap((part) => Array.from(part)));

/** A frame whose bytes look like the start of a boundary here and there. */
function makeFrame(length: number) {
  const frame = Uint8Array.from({ length }, (_, i) => (i * 7 + 3) % 251);

  for (let at = 40; at + 8 < length; at += 97) {
    frame.set(bytesOf(`\r\n--${BOUNDARY.slice(0, 4)}`), at);
  }

  return frame;
}

const HEADER = bytesOf(
  `--${BOUNDARY}\r\nContent-Type: application/octet-stream; transfer-syntax=${HTJ2K}\r\n\r\n`
);
const TRAILER = bytesOf(`\r\n--${BOUNDARY}--\r\n`);

const FORMATS = {
  'one part': (frame: Uint8Array) => ({
    contentType: `application/octet-stream; transfer-syntax=${HTJ2K}`,
    body: frame,
  }),
  multipart: (frame: Uint8Array) => ({
    contentType: `multipart/related; boundary=${BOUNDARY}`,
    body: join(HEADER, frame, TRAILER),
  }),
};

function cut(body: Uint8Array, size: number) {
  return Array.from({ length: Math.ceil(body.length / size) }, (_, i) =>
    body.slice(i * size, (i + 1) * size)
  );
}

async function serve(url: string, { headers }) {
  const { contentType, pieces, length, breaksOff } = answers.get(url);
  const waiting = [...pieces];

  ranges.push(headers.Range);

  return {
    status: 200,
    headers: {
      get: (name: string) =>
        ({
          'content-type': contentType,
          'content-length': length === undefined ? null : `${length}`,
        })[name.toLowerCase()] ?? null,
    },
    arrayBuffer: async () => join(...pieces).buffer,
    body: {
      getReader: () => ({
        read: async () => {
          await new Promise((resolve) => setTimeout(resolve));
          if (breaksOff && !waiting.length) {
            throw new TypeError('network error');
          }
          return { done: !waiting.length, value: waiting.shift() };
        },
      }),
    },
  };
}

function load(
  name: string,
  answer: Answer,
  options: CornerstoneWadoRsLoaderOptions = {}
) {
  answers.set(name, answer);

  return loadImage(
    `wadors:${name}`,
    Object.assign(options, {
      retrieveOptions: {
        streaming: true,
        // Every piece after the header of the part can give a decode.
        initialChunkSize: HEADER.length,
        chunkSize: 1,
        msBetweenDecode: 0,
        decodeLevel: 0,
        ...options.retrieveOptions,
      },
    }) as never
  ).promise;
}

beforeEach(() => {
  answers = new Map();
  ranges = [];
  decoded = [];
  globalThis.fetch = serve as never;
  (createImage as jest.Mock).mockImplementation(async (id, pixelData) => {
    decoded.push({ id, bytes: Array.from(pixelData), pixelData });
    // The transfer to the worker, after which the page has an empty buffer.
    structuredClone(pixelData, { transfer: [pixelData.buffer] });
    await new Promise((resolve) => setTimeout(resolve));
    return { imageId: id };
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe.each(Object.keys(FORMATS))('A streamed frame in %s', (format) => {
  const frame = makeFrame(700);
  const { contentType, body } = FORMATS[format](frame);
  // A part can end within the boundary, and has its first bytes then.
  const frameAndEnd = body.slice(
    body.length -
      (format === 'multipart' ? frame.length + TRAILER.length : frame.length)
  );

  it.each([
    ['whole', body.length, body.length],
    ['in large pieces', 256, body.length],
    ['in small pieces', 13, body.length],
    ['in large pieces without a length', 256, undefined],
    ['in small pieces without a length', 13, undefined],
    ['with a length that is too small', 64, 100],
    ['with a length that matches an intermediate chunk', 128, 256],
    ['with a length that is far too large', 64, 1e15],
    ['with a length that is no number', 64, NaN],
  ])('gives the same bytes %s', async (_, size, length) => {
    const image = await load('frame', {
      contentType,
      pieces: cut(body, size),
      length,
    });
    const parts = decoded.slice(0, -1);

    // Each decode gets more of the frame than the one before, from its start.
    parts.forEach(({ bytes }, i) => {
      expect(bytes).toEqual(Array.from(frameAndEnd.subarray(0, bytes.length)));
      expect(bytes.length).toBeGreaterThan(parts[i - 1]?.bytes.length ?? 0);
    });
    expect(decoded.at(-1).bytes).toEqual(Array.from(frame));
    expect(image).toMatchObject({ imageQualityStatus: FULL_RESOLUTION });
  });

  it('tells the quality of each step, and the last one once', async () => {
    const steps = [];
    const { iterator } = load('steps', {
      contentType,
      pieces: cut(body, 200),
      length: body.length,
    }) as never as { iterator: AsyncIterable<object> };

    for await (const { imageQualityStatus } of iterator as never) {
      steps.push(imageQualityStatus);
    }

    expect(steps.length).toBeGreaterThan(1);
    expect(steps).toEqual([
      ...steps.slice(0, -1).map(() => LOSSY),
      FULL_RESOLUTION,
    ]);
  });

  it('decodes the last bytes once when EOF arrives separately', async () => {
    const image = await load('without-length', {
      contentType,
      pieces: [body],
    });
    expect(
      decoded.filter(({ bytes }) => bytes.length === frame.length)
    ).toHaveLength(1);
    expect(decoded.at(-1).bytes).toEqual(Array.from(frame));
    expect(image.imageQualityStatus).toBe(FULL_RESOLUTION);
  });

  it('gives every decode a buffer of its own that holds nothing else', async () => {
    const transferred = new Set<ArrayBufferLike>();

    (createImage as jest.Mock).mockImplementation(async (id, pixelData) => {
      decoded.push({ id, bytes: Array.from(pixelData), pixelData });
      expect(transferred.has(pixelData.buffer)).toBe(false);
      expect(pixelData.byteOffset).toBe(0);
      expect(pixelData.byteLength).toBe(pixelData.buffer.byteLength);
      transferred.add(pixelData.buffer);
      // A slow worker: the rest of the frame arrives meanwhile.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { imageId: id };
    });
    await load('slow', { contentType, pieces: cut(body, 20) });

    expect(transferred.size).toBe(decoded.length);
    // What came later changed nothing in the bytes of an earlier decode.
    decoded.forEach(({ bytes, pixelData }) =>
      expect(Array.from(pixelData)).toEqual(bytes)
    );
  });

  it('fails when the connection breaks off, and starts anew when it is asked for again', async () => {
    const options = {} as CornerstoneWadoRsLoaderOptions;
    const answer = { contentType, pieces: cut(body, 90), length: body.length };

    await expect(
      load(
        'retried',
        { ...answer, pieces: answer.pieces.slice(0, 5), breaksOff: true },
        options
      )
    ).rejects.toThrow('network error');
    decoded.length = 0;
    const image = await load('retried', answer, options);

    expect(decoded.at(-1).bytes).toEqual(Array.from(frame));
    expect(image).toMatchObject({ imageQualityStatus: FULL_RESOLUTION });
  });

  it('reserves no more than twice what has arrived, whatever length the server tells', async () => {
    const reserved: number[] = [];
    const TypedArray = globalThis.Uint8Array;

    globalThis.Uint8Array = new Proxy(TypedArray, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'number') {
          reserved.push(args[0]);
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      await load('reserved', {
        contentType,
        pieces: cut(body, 64),
        length: 1e8,
      });
    } finally {
      globalThis.Uint8Array = TypedArray;
    }

    expect(Math.max(...reserved)).toBeLessThanOrEqual(2 * body.length);
  });
});

describe('The results of a stream belong to the application that reads them', () => {
  const frame = makeFrame(700);
  const retrieveOptions = {
    streaming: true,
    initialChunkSize: HEADER.length,
    chunkSize: 1,
  };
  const requests = {
    getPixelData: (url: string) =>
      getPixelData(url, `wadors:${url}`, undefined, {
        retrieveOptions,
      } as never),
    'internal.streamRequest': (url: string) =>
      internal.streamRequest(url, `wadors:${url}`, {}, {
        retrieveOptions,
      } as never),
  };
  const uses = {
    'changes the first one': (pixelData: Uint8Array) => pixelData.fill(88),
    'gives the first one away': (pixelData: Uint8Array) =>
      structuredClone(pixelData, { transfer: [pixelData.buffer] }),
  };
  const cases = Object.keys(requests).flatMap((request) =>
    Object.keys(FORMATS).flatMap((format) =>
      Object.keys(uses).map((use) => [request, format, use])
    )
  );

  /** Reads all results of a stream that comes in four pieces. */
  async function readAll(request: string, format: string, onResult) {
    const { contentType, body } = FORMATS[format](frame);
    const results = [];

    answers.set(format, { contentType, pieces: cut(body, 200) });
    const { iterator } = requests[request](format) as never as {
      iterator: AsyncIterable<{ pixelData: Uint8Array }>;
    };
    for await (const result of iterator) {
      onResult(result, results.length);
      results.push(result);
    }

    return results;
  }

  it.each(cases)('%s, %s: the others stay when it %s', async (...names) => {
    const [request, format, use] = names;

    const results = await readAll(request, format, ({ pixelData }, index) => {
      if (!index) {
        uses[use](pixelData);
      }
    });

    expect(results.length).toBeGreaterThan(1);
    expect(Array.from(results.at(-1).pixelData)).toEqual(Array.from(frame));
  });

  it.each(Object.keys(FORMATS))(
    'one that is read at the end has what had arrived with it: %s',
    async (format) => {
      const results = await readAll('getPixelData', format, () => undefined);

      expect(results[0].pixelData.length).toBeLessThan(frame.length);
      expect(results.at(-1).pixelData).toHaveLength(frame.length);
      results.forEach((result) => {
        const { pixelData } = result;

        // A part can end within the boundary behind the frame.
        expect(Array.from(pixelData.subarray(0, frame.length))).toEqual(
          Array.from(frame.subarray(0, pixelData.length))
        );
        // The same array each time, of its own size, as a plain property.
        expect(result.pixelData).toBe(pixelData);
        expect({ ...result }.pixelData).toBe(pixelData);
        expect(pixelData.byteLength).toBe(pixelData.buffer.byteLength);
      });
      expect(new Set(results.map((x) => x.pixelData.buffer)).size).toBe(
        results.length
      );
    }
  );

  it.each(Object.keys(requests))(
    'and are plain objects, whose bytes change only on themselves: %s',
    async (request) => {
      const [result] = await readAll(request, 'one part', () => undefined);
      const { pixelData } = result;
      const own = Uint8Array.of(1);

      expect(Object.getOwnPropertyDescriptor(result, 'pixelData')).toEqual({
        value: pixelData,
        writable: true,
        enumerable: true,
        configurable: true,
      });

      const derived = Object.create(result);
      const copy = Object.defineProperties(
        {} as typeof result,
        Object.getOwnPropertyDescriptors(result)
      );

      derived.pixelData = own;
      copy.pixelData = own;
      expect(result.pixelData).toBe(pixelData);

      expect(Reflect.set(Object.freeze(result), 'pixelData', own)).toBe(false);
      expect(result.pixelData).toBe(pixelData);
    }
  );

  it('and take the bytes that it puts there, read before or not', async () => {
    const own = Uint8Array.of(1);
    const [unread] = await readAll('getPixelData', 'one part', () => undefined);
    const [read] = await readAll('getPixelData', 'one part', (result) =>
      expect(result.pixelData).not.toBe(own)
    );

    [unread, read].forEach((result) => {
      result.pixelData = own;
      expect(result.pixelData).toBe(own);
    });
  });
});

describe('The end of a multipart frame', () => {
  const frame = makeFrame(150);
  const { contentType, body } = FORMATS.multipart(frame);
  const cuts = Array.from(
    { length: TRAILER.length + 1 },
    (_, i) => HEADER.length + frame.length + i
  );

  it('is found wherever a piece ends in the boundary', async () => {
    for (const at of cuts) {
      decoded.length = 0;
      await load('cut', {
        contentType,
        pieces: [body.slice(0, at), body.slice(at)],
      });

      expect([at, decoded.at(-1).bytes]).toEqual([at, Array.from(frame)]);
    }
  });

  it('waits for a split header before decoding any pixels', async () => {
    await load(
      'header',
      { contentType, pieces: cut(body, 17) },
      {
        retrieveOptions: { initialChunkSize: 1 } as never,
      }
    );
    expect(decoded[0].bytes.length).toBeGreaterThan(0);
    expect(decoded.at(-1).bytes).toEqual(Array.from(frame));
  });

  it('keeps a boundary name or an unfinished delimiter inside the pixels', async () => {
    const pixels = join(
      frame,
      bytesOf(`--${BOUNDARY}\r\n--${BOUNDARY}x`),
      frame
    );
    const { body } = FORMATS.multipart(pixels);
    await load('lookalike', { contentType, pieces: cut(body, 31) });
    expect(decoded.at(-1).bytes).toEqual(Array.from(pixels));
  });

  it('rejects a response that stops inside the closing delimiter', async () => {
    const bytes = body.slice(0, -3);
    await expect(
      load('half-delimiter', {
        contentType,
        pieces: [bytes],
        length: bytes.length,
      })
    ).rejects.toThrow('terminating boundary not found');
  });

  it('that never comes fails the load, and gives no whole image', async () => {
    const isShown = jest.fn();

    await expect(
      load('truncated', {
        contentType,
        pieces: cut(body.slice(0, -40), 50),
      }).then(isShown)
    ).rejects.toThrow('terminating boundary not found');
    expect(isShown).not.toHaveBeenCalled();
    decoded.forEach(({ bytes }) =>
      expect(bytes.length).toBeLessThan(frame.length)
    );
  });
});

describe('Several streamed frames', () => {
  it('retries a failed progressive decode at EOF even if no bytes follow', async () => {
    const frame = makeFrame(600);
    const { contentType, body } = FORMATS['one part'](frame);
    (createImage as jest.Mock).mockRejectedValueOnce(
      new Error('partial frame')
    );
    const image = await load('retry-decode', { contentType, pieces: [body] });
    expect(createImage).toHaveBeenCalledTimes(2);
    expect(decoded.at(-1).bytes).toEqual(Array.from(frame));
    expect(image.imageQualityStatus).toBe(FULL_RESOLUTION);
  });

  it('at the same time do not share their bytes', async () => {
    const frames = [makeFrame(500), makeFrame(501).reverse(), makeFrame(90)];

    await Promise.all(
      frames.map((frame, i) => {
        const { contentType, body } = FORMATS.multipart(frame);

        return load(`frame${i}`, { contentType, pieces: cut(body, 37) });
      })
    );

    frames.forEach((frame, i) =>
      expect(
        decoded.filter(({ id }) => id === `wadors:frame${i}`).at(-1).bytes
      ).toEqual(Array.from(frame))
    );
  });

  it('can be followed by a byte range for the same frame, which starts anew', async () => {
    const frame = makeFrame(300);
    const { contentType, body } = FORMATS.multipart(frame);
    const answer = { contentType, pieces: cut(body, 50), length: body.length };
    const options = {} as CornerstoneWadoRsLoaderOptions;

    await load('staged', answer, options);
    options.retrieveOptions = { rangeIndex: -1 } as never;
    const image = await loadImage('wadors:staged', options).promise;

    expect(ranges).toEqual([undefined, 'bytes=0-']);
    expect(decoded.at(-1).bytes).toEqual(Array.from(frame));
    expect(image).toMatchObject({ imageQualityStatus: FULL_RESOLUTION });
  });
});

describe('The work for a streamed frame', () => {
  const PIECE = 100;

  /** Counts the bytes that a load copies and searches. */
  async function countBytes(length: number) {
    const { contentType, body } = FORMATS.multipart(makeFrame(length));
    const pieces = cut(body, PIECE);
    const work = { copied: 0, searched: 0 };
    const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
    const { set, slice, indexOf } = typedArray;

    // No decode, so that every byte is one of the request.
    (createImage as jest.Mock).mockImplementation(async () => ({}));
    typedArray.set = function (source, ...rest) {
      work.copied += source.length;
      return set.call(this, source, ...rest);
    };
    typedArray.slice = function (...args) {
      const copy = slice.apply(this, args);
      work.copied += copy.length;
      return copy;
    };
    typedArray.indexOf = function (value, from = 0) {
      const found = indexOf.call(this, value, from);
      work.searched += (found < 0 ? this.length : found + 1) - from;
      return found;
    };
    try {
      await load(
        `work${length}`,
        { contentType, pieces, length: body.length },
        // The clock leaves most parts without a decode, as on a fast line.
        { retrieveOptions: { msBetweenDecode: 1e9 } as never }
      );
    } finally {
      Object.assign(typedArray, { set, slice, indexOf });
    }

    return {
      copied: work.copied / body.length,
      searched: work.searched / body.length,
    };
  }

  it('does not grow with the number of its pieces', async () => {
    const small = await countBytes(20 * PIECE);
    const large = await countBytes(400 * PIECE);

    // Into the buffer, into larger buffers, and for the last decode.
    expect(large.copied).toBeLessThan(4);
    // Each piece goes back by the length of a boundary.
    expect(large.searched).toBeLessThan(1.5);
    expect(large.searched / small.searched).toBeLessThan(1.2);
  });
});
