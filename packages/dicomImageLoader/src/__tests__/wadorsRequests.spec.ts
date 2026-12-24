import createImage from '../imageLoader/createImage';
import loadImage from '../imageLoader/wadors/loadImage';
import type { CornerstoneWadoRsLoaderOptions } from '../imageLoader/wadors/loadImage';

// The requests are the subject, so the frame is not decoded.
jest.mock('../imageLoader/createImage', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const frame = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
const imageId = 'wadors:https://server/instances/1/frames/1';
const requests: { url: string; headers: Record<string, string> }[] = [];

/** A server that gives the frame as one part, whole or by byte range. */
async function serveFrame(url: string, { headers }) {
  requests.push({ url, headers: { ...headers } });

  const [, first, last] = /bytes=(\d+)-(\d*)/.exec(headers.Range ?? '') ?? [];
  const body = first
    ? frame.slice(Number(first), last ? Number(last) + 1 : undefined)
    : frame;
  const responseHeaders = new Map([
    ['content-type', 'application/octet-stream'],
    ['content-length', `${body.length}`],
  ]);

  if (first) {
    responseHeaders.set(
      'content-range',
      `bytes ${first}-${Number(first) + body.length - 1}/${frame.length}`
    );
  }

  const chunks = [body];

  return {
    status: first ? 206 : 200,
    headers: {
      get: (name: string) => responseHeaders.get(name.toLowerCase()) ?? null,
    },
    arrayBuffer: async () => body.slice().buffer,
    body: {
      getReader: () => ({
        read: async () => ({ done: !chunks.length, value: chunks.shift() }),
      }),
    },
  };
}

function load(retrieveOptions: Record<string, unknown>) {
  return loadImage(imageId, {
    retrieveOptions,
  } as CornerstoneWadoRsLoaderOptions).promise;
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  requests.length = 0;
  globalThis.fetch = serveFrame as unknown as typeof fetch;
  (createImage as jest.Mock).mockImplementation(async (id, pixelData) => ({
    imageId: id,
    pixelData,
  }));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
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
