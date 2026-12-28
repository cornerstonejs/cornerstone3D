import { getWebWorkerManager, metaData } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/metadata';
import * as dicomParser from 'dicom-parser';
import loadWadors from '../imageLoader/wadors/loadImage';
import { loadImageFromPromise } from '../imageLoader/wadouri/loadImage';
import type { CornerstoneWadoRsLoaderOptions } from '../imageLoader/wadors/loadImage';

// The native decoders run here. The WASM ones do not load under jest, so an
// HTJ2K "frame" is one that gives back the bytes it got.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => ({
  __esModule: true,
  default: async (pixelData, imageFrame) => ({
    ...imageFrame,
    pixelData: Uint8Array.from(pixelData),
  }),
}));

const ENCAPSULATED_UNCOMPRESSED = '1.2.840.10008.1.2.1.98';
const HTJ2K = '1.2.840.10008.1.2.4.202';
const SIZE = 16;
const FRAME_BYTES = SIZE * SIZE;

type Message = { data: unknown };
type Listener = (event: Message) => void;

/** The bytes that each message with pixels copied, by the side that sent it. */
const copied = { toWorker: [] as number[], toPage: [] as number[] };

// A cloned message belongs to another realm, so its classes are not the ones here.
const tagOf = (value: unknown) => Object.prototype.toString.call(value);

function buffersIn(value: unknown, found = new Set<ArrayBufferLike>()) {
  if (ArrayBuffer.isView(value)) {
    found.add(value.buffer);
  } else if (/ArrayBuffer\]$/.test(tagOf(value))) {
    found.add(value as ArrayBuffer);
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => buffersIn(item, found));
  }
  return found;
}

/** Two ends that pass messages as a page and its worker do. */
function makeChannel() {
  const listeners = { page: new Set<Listener>(), worker: new Set<Listener>() };

  const end = (own: 'page' | 'worker', other: 'page' | 'worker') => ({
    addEventListener: (type: string, listener: Listener) =>
      type === 'message' && listeners[own].add(listener),
    removeEventListener: (_: string, listener: Listener) =>
      listeners[own].delete(listener),
    terminate: () => undefined,
    postMessage: (message: unknown, transfer: ArrayBuffer[] = []) => {
      const buffers = [...buffersIn(message)];

      if (buffers.length) {
        copied[own === 'page' ? 'toWorker' : 'toPage'].push(
          buffers
            .filter((buffer) => !transfer.includes(buffer as ArrayBuffer))
            .filter((buffer) => tagOf(buffer) === '[object ArrayBuffer]')
            .reduce((sum, { byteLength }) => sum + byteLength, 0)
        );
      }

      const data = structuredClone(message, { transfer });
      queueMicrotask(() =>
        listeners[other].forEach((listener) => listener({ data }))
      );
    },
  });

  return { page: end('page', 'worker'), worker: end('worker', 'page') };
}

/** Runs the module of the decode worker in this process. */
function startWorker() {
  const { page, worker } = makeChannel();
  const { self } = globalThis;

  Object.defineProperty(globalThis, 'self', {
    value: worker,
    configurable: true,
  });
  jest.isolateModules(() => {
    require('../decodeImageFrameWorker');
  });
  Object.defineProperty(globalThis, 'self', {
    value: self,
    configurable: true,
  });

  return page as unknown as Worker;
}

const frameOf = (value: number) =>
  Uint8Array.from({ length: FRAME_BYTES }, (_, i) => (value + i) % 251);

/** The image ids name the bits of a sample, 8 without a number. */
function pixelModule(type: string, imageId: string) {
  if (type !== 'imagePixelModule' || !imageId.includes('copies')) {
    return;
  }

  const bits = Number(/copies(\d+)/.exec(imageId)?.[1] ?? 8);

  return {
    samplesPerPixel: 1,
    photometricInterpretation: 'MONOCHROME2',
    rows: SIZE,
    columns: SIZE,
    bitsAllocated: bits,
    bitsStored: bits,
    pixelRepresentation: 0,
  };
}

const pixelsOf = (image) => Array.from(image.getPixelData());

beforeAll(() => {
  metaData.addProvider(pixelModule, 10000);
  getWebWorkerManager().registerWorker('dicomImageLoader', startWorker);
});

afterAll(() => {
  metaData.removeProvider(pixelModule);
  getWebWorkerManager().terminate('dicomImageLoader');
});

beforeEach(() => {
  copied.toWorker.length = 0;
  copied.toPage.length = 0;
});

describe('a wadors frame', () => {
  const imageId = 'wadors:https://server/copies/frames/1';
  const originalFetch = globalThis.fetch;

  /** A server that gives a frame by byte range. */
  function respondWith(contentType: string, body: Uint8Array) {
    const answer = async (_: string, { headers }) => {
      const [, first, last] = /(\d+)-(\d*)/.exec(headers.Range);
      const end = last ? Number(last) + 1 : body.length;

      return {
        status: 206,
        headers: new Map([
          ['content-type', contentType],
          ['Content-Range', `bytes ${first}-${end - 1}/${body.length}`],
        ]),
        arrayBuffer: async () => body.slice(Number(first), end).buffer,
      };
    };
    globalThis.fetch = answer as unknown as typeof fetch;
  }

  const load = (options: Record<string, unknown>) =>
    loadWadors(imageId, options as CornerstoneWadoRsLoaderOptions).promise;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('goes to the worker and back without a copy', async () => {
    respondWith('application/octet-stream', frameOf(3));

    const image = await load({ retrieveOptions: { rangeIndex: -1 } });

    expect(pixelsOf(image)).toEqual(Array.from(frameOf(3)));
    expect(copied).toEqual({ toWorker: [0], toPage: [0] });
  });

  it('goes on from the bytes received after a part was decoded', async () => {
    const content = frameOf(5);
    respondWith(`application/octet-stream; transfer-syntax=${HTJ2K}`, content);
    const options = {
      retrieveOptions: { rangeIndex: 0, initialChunkSize: 100, decodeLevel: 0 },
      streamingData: undefined,
    };

    const part = await load(options);
    const { streamingData } = options;
    const image = await load({
      retrieveOptions: { rangeIndex: -1 },
      streamingData,
    });

    expect(pixelsOf(part)).toEqual(Array.from(content.slice(0, 100)));
    expect(pixelsOf(image)).toEqual(Array.from(content));
    expect(copied).toEqual({ toWorker: [0, 0], toPage: [0, 0] });
  });

  it('is decoded into shared memory, which is not transferred', async () => {
    respondWith('application/octet-stream', frameOf(7));
    const arrayBuffer = new SharedArrayBuffer(FRAME_BYTES);

    await load({
      retrieveOptions: { rangeIndex: -1 },
      targetBuffer: { type: 'Uint8Array', arrayBuffer },
    });

    expect(Array.from(new Uint8Array(arrayBuffer))).toEqual(
      Array.from(frameOf(7))
    );
    expect(copied).toEqual({ toWorker: [0], toPage: [0] });
  });

  // The metadata keep the bytes of a registered file, so they must stay.
  it('of a registered file loads again after it left the cache', async () => {
    const registered = frameOf(9);
    const provider = (type: string, id: string) =>
      type === Enums.MetadataModules.COMPRESSED_FRAME_DATA && id === imageId
        ? {
            pixelData: [registered],
            transferSyntaxUid: '1.2.840.10008.1.2.1',
          }
        : undefined;
    metaData.addProvider(provider, 10000);

    // The options of a request can ask for the transfer of bytes that the
    // request knows nothing of.
    const images = [
      await load({ transferPixelData: true }),
      await load({ transferPixelData: true }),
    ];
    metaData.removeProvider(provider);

    expect(images.map(pixelsOf)).toEqual([
      Array.from(frameOf(9)),
      Array.from(frameOf(9)),
    ]);
    expect(copied.toPage).toEqual([0, 0]);
  });
});

describe('a native frame that starts anywhere in its response', () => {
  const { fetch: originalFetch, XMLHttpRequest: originalXhr } = globalThis;
  const text = (value: string) =>
    Uint8Array.from(value, (c) => c.charCodeAt(0));

  /** A response whose frame starts at this place past a multiple of eight. */
  function responseOf(frame: Uint8Array, place: number) {
    const start =
      '--part\r\nContent-Type: application/octet-stream; transfer-syntax=1.2.840.10008.1.2.1\r\nX-Pad: ';
    const padding = (place - start.length - 4 + 800) % 8;
    const header = text(`${start}${'p'.repeat(padding)}\r\n\r\n`);
    const end = text('\r\n--part--\r\n');
    const body = new Uint8Array(header.length + frame.length + end.length);

    expect(header.length % 8).toBe(place);
    body.set(header);
    body.set(frame, header.length);
    body.set(end, header.length + frame.length);

    return body;
  }

  /** Answers a plain request, and a streamed one in two pieces. */
  function serve(body: Uint8Array) {
    const contentType = 'multipart/related; boundary=part';
    const pieces = [body.slice(0, 200), body.slice(200)];

    globalThis.XMLHttpRequest = class {
      readyState = 4;
      status = 200;
      response = body.slice().buffer;
      onreadystatechange?: (event: unknown) => void;
      open() {}
      setRequestHeader() {}
      getResponseHeader = () => contentType;
      send() {
        this.onreadystatechange?.({});
      }
    } as never;
    globalThis.fetch = (async () => ({
      status: 200,
      headers: new Map([['content-type', contentType]]),
      body: {
        getReader: () => ({
          read: async () => ({ done: !pieces.length, value: pieces.shift() }),
        }),
      },
    })) as never;
  }

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXhr;
  });

  it.each([
    [8, 'a plain request', {}],
    [16, 'a plain request', {}],
    [32, 'a plain request', {}],
    [8, 'a stream', { streaming: true, initialChunkSize: 150 }],
    [16, 'a stream', { streaming: true, initialChunkSize: 150 }],
    [32, 'a stream', { streaming: true, initialChunkSize: 150 }],
  ])(
    'has its samples of %d bits after %s',
    async (bits, _, retrieveOptions) => {
      const samples = Array.from(
        { length: SIZE * SIZE },
        (_, i) => (i * 7) % 251
      );
      const Samples = { 8: Uint8Array, 16: Uint16Array, 32: Uint32Array }[bits];
      const frame = new Uint8Array(Samples.from(samples).buffer);

      for (let place = 0; place < 8; place++) {
        serve(responseOf(frame, place));
        const image = await loadWadors(
          `wadors:https://server/copies${bits}/${place}/frames/1`,
          { retrieveOptions } as unknown as CornerstoneWadoRsLoaderOptions
        ).promise;

        expect([place, pixelsOf(image)]).toEqual([place, samples]);
      }
      // The decode gets bytes of its own, which go to the worker without a copy.
      expect(copied.toWorker).toEqual(new Array(8).fill(0));
    }
  );
});

describe('a frame of a multi-frame file', () => {
  /** An encapsulated file whose offset table gives each frame its fragment. */
  function encapsulatedFile(frames: Uint8Array[]) {
    const u16 = (value: number) => [value & 255, value >> 8];
    const u32 = (value: number) => [...u16(value & 65535), ...u16(value >> 16)];
    const text = (value: string) => Array.from(value, (c) => c.charCodeAt(0));
    const element = (
      group: number,
      tag: number,
      vr: string,
      value: number[]
    ) =>
      value.length % 2
        ? element(group, tag, vr, [...value, 0])
        : [
            ...u16(group),
            ...u16(tag),
            ...text(vr),
            ...u16(value.length),
            ...value,
          ];
    const item = (value: number[]) => [
      ...u16(0xfffe),
      ...u16(0xe000),
      ...u32(value.length),
      ...value,
    ];
    const meta = element(2, 0x10, 'UI', text(ENCAPSULATED_UNCOMPRESSED));
    const offsets = frames.flatMap((_, i) => u32(i * (FRAME_BYTES + 8)));

    return Uint8Array.from([
      ...new Array(128).fill(0),
      ...text('DICM'),
      ...element(2, 0, 'UL', u32(meta.length)),
      ...meta,
      ...element(0x28, 8, 'IS', text(`${frames.length}`)),
      ...u16(0x7fe0),
      ...u16(0x10),
      ...text('OB'),
      0,
      0,
      ...u32(0xffffffff),
      ...item(offsets),
      ...frames.flatMap((frame) => item(Array.from(frame))),
      ...u16(0xfffe),
      ...u16(0xe0dd),
      ...u32(0),
    ]);
  }

  // dicom-parser gives a view of the whole file for a frame in one fragment,
  // and postMessage copies all that a view looks at.
  it('sends its own bytes to the worker and not the file', async () => {
    const frames = [11, 12, 13].map(frameOf);
    const dataSet = dicomParser.parseDicom(encapsulatedFile(frames));
    const load = (frame: number) =>
      loadImageFromPromise(
        Promise.resolve(dataSet),
        `wadouri:copies?frame=${frame + 1}`,
        frame,
        'copies',
        { transferPixelData: true } as never
      ).promise;

    const images = [await load(0), await load(1), await load(2)];
    const again = await load(0);

    expect([...images, again].map(pixelsOf)).toEqual(
      [...frames, frames[0]].map((frame) => Array.from(frame))
    );
    expect(copied).toEqual({ toWorker: [0, 0, 0, 0], toPage: [0, 0, 0, 0] });
  });
});
