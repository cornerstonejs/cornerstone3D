import { readFileSync } from 'fs';
import {
  cache,
  Enums,
  eventTarget,
  getWebWorkerManager,
  imageLoader,
  metaData,
} from '@cornerstonejs/core';
import { decodeImageFrame } from '../decodeImageFrameWorker';
import createImage from '../imageLoader/createImage';
import decodeJPEG2000 from '../shared/decoders/decodeJPEG2000';
import decodeHTJ2K from '../shared/decoders/decodeHTJ2K';

// The real codecs run here. Jest cannot fetch their binaries, so the factories
// get the bytes. The encoders write the frames of this test.
const mockWithBinary = (script: string, binary: string) => (options) =>
  jest.requireActual(script)({
    ...options,
    wasmBinary: readFileSync(require.resolve(binary)),
    print: () => undefined,
    printErr: () => undefined,
  });

jest.mock(
  '@cornerstonejs/codec-openjpeg/decodewasmjs',
  () => (options) =>
    mockWithBinary(
      '@cornerstonejs/codec-openjpeg/decodewasmjs',
      '@cornerstonejs/codec-openjpeg/decodewasm'
    )(options)
);
jest.mock(
  '@cornerstonejs/codec-openjph/wasmjs',
  () => (options) =>
    mockWithBinary(
      '@cornerstonejs/codec-openjph/wasmjs',
      '@cornerstonejs/codec-openjph/wasm'
    )(options)
);

type Picture = { width: number; height: number; pixels: Uint16Array };

const picture = (
  width: number,
  height: number,
  valueAt: (x: number, y: number) => number
): Picture => ({
  width,
  height,
  pixels: Uint16Array.from({ length: width * height }, (_, i) =>
    valueAt(i % width, Math.floor(i / width))
  ),
});

const first = picture(64, 48, (x, y) => 300 + ((x * 7 + y * 13) % 640));
const second = picture(64, 48, (x, y) => (x & 8 ? 2500 : 600) + y);
const small = picture(32, 24, (x, y) => (y & 4 ? 1800 : 90) + x);

function encode(encoder, { width, height, pixels }: Picture): Uint8Array {
  encoder
    .getDecodedBuffer({
      width,
      height,
      bitsPerSample: 16,
      componentCount: 1,
      isSigned: false,
      isUsingColorTransform: false,
    })
    .set(new Uint8Array(pixels.buffer));
  encoder.encode();
  const encoded = Uint8Array.from(encoder.getEncodedBuffer());
  encoder.delete();
  return encoded;
}

const codecs = {
  'JPEG 2000': {
    transferSyntax: '1.2.840.10008.1.2.4.90',
    decode: decodeJPEG2000,
    encoder: async () => {
      const codec = await mockWithBinary(
        '@cornerstonejs/codec-openjpeg/wasmjs',
        '@cornerstonejs/codec-openjpeg/wasm'
      )({});
      return () => {
        const encoder = new codec.J2KEncoder();
        encoder.setCompressionRatio(0, 0);
        encoder.setDecompositions(2);
        return encoder;
      };
    },
    // The codec gives no pixels when the end marker is missing.
    damage: (frame: Uint8Array) => frame.slice(0, -2),
  },
  HTJ2K: {
    transferSyntax: '1.2.840.10008.1.2.4.201',
    decode: decodeHTJ2K,
    encoder: async () => {
      const codec = await mockWithBinary(
        '@cornerstonejs/codec-openjph/wasmjs',
        '@cornerstonejs/codec-openjph/wasm'
      )({});
      return () => new codec.HTJ2KEncoder();
    },
    // The codec shows what it has of a frame that ends early, which the
    // progressive load relies on. It gives no pixels without a whole header.
    damage: (frame: Uint8Array) => frame.slice(0, 60),
  },
};

describe.each(Object.entries(codecs))(
  'a damaged %s frame',
  (name, { decode, encoder, damage, transferSyntax }) => {
    const frames = {} as Record<'first' | 'second' | 'small', Uint8Array>;
    const load = async (frame: Uint8Array) => {
      const image = await decode(frame as never, { bytesPerPixel: 2 });
      return {
        columns: image.columns,
        rows: image.rows,
        pixels: Array.from(image.pixelData as Uint16Array),
      };
    };
    const contentOf = ({ width, height, pixels }: Picture) => ({
      columns: width,
      rows: height,
      pixels: Array.from(pixels),
    });

    beforeAll(async () => {
      const create = await encoder();
      frames.first = encode(create(), first);
      frames.second = encode(create(), second);
      frames.small = encode(create(), small);
    });

    it('fails when it is the first frame of the worker', async () => {
      await expect(load(damage(frames.second))).rejects.toThrow(
        'could not be decoded'
      );
    });

    it('fails and does not show the frame decoded before it', async () => {
      expect(await load(frames.first)).toEqual(contentOf(first));
      await expect(load(damage(frames.second))).rejects.toThrow(
        'could not be decoded'
      );
      expect(await load(frames.second)).toEqual(contentOf(second));
    });

    it('fails when the frame before it had another size', async () => {
      expect(await load(frames.first)).toEqual(contentOf(first));
      await expect(load(damage(frames.small))).rejects.toThrow(
        'could not be decoded'
      );
      expect(await load(frames.small)).toEqual(contentOf(small));
      await expect(load(damage(frames.first))).rejects.toThrow(
        'could not be decoded'
      );
      expect(await load(frames.first)).toEqual(contentOf(first));
    });

    it('fails the load of its image, which loads when tried again', async () => {
      const good = `wavelet:${name}/good`;
      const failed = `wavelet:${name}/failed`;
      const sent = { [good]: frames.first, [failed]: damage(frames.second) };
      const events: string[] = [];
      const note = ({ type, detail }) =>
        events.push(`${type} ${detail.imageId ?? detail.image.imageId}`);
      const provider = (type: string) =>
        type === 'imagePixelModule'
          ? {
              samplesPerPixel: 1,
              photometricInterpretation: 'MONOCHROME2',
              rows: second.height,
              columns: second.width,
              bitsAllocated: 16,
              bitsStored: 16,
              pixelRepresentation: 0,
            }
          : undefined;
      const { IMAGE_LOADED, IMAGE_LOAD_FAILED } = Enums.Events;
      metaData.addProvider(provider, 10000);
      imageLoader.registerImageLoader('wavelet', ((imageId: string) => ({
        promise: createImage(imageId, sent[imageId], transferSyntax),
      })) as never);
      eventTarget.addEventListener(IMAGE_LOADED, note);
      eventTarget.addEventListener(IMAGE_LOAD_FAILED, note);
      const worker = jest
        .spyOn(getWebWorkerManager(), 'executeTask')
        .mockImplementation((async (_, __, task) =>
          decodeImageFrame(
            task.imageFrame,
            task.transferSyntax,
            task.pixelData,
            task.decodeConfig,
            task.options,
            undefined
          )) as never);

      try {
        const before = await imageLoader.loadAndCacheImage(good);
        await expect(imageLoader.loadAndCacheImage(failed)).rejects.toThrow(
          'could not be decoded'
        );
        expect(cache.getImage(failed)).toBeUndefined();

        sent[failed] = frames.second;
        const image = await imageLoader.loadAndCacheImage(failed);

        expect(Array.from(before.getPixelData())).toEqual(
          Array.from(first.pixels)
        );
        expect(image.imageId).toBe(failed);
        expect(Array.from(image.getPixelData())).toEqual(
          Array.from(second.pixels)
        );
        expect(events).toEqual([
          `${IMAGE_LOADED} ${good}`,
          `${IMAGE_LOAD_FAILED} ${failed}`,
          `${IMAGE_LOADED} ${failed}`,
        ]);
      } finally {
        worker.mockRestore();
        eventTarget.removeEventListener(IMAGE_LOADED, note);
        eventTarget.removeEventListener(IMAGE_LOAD_FAILED, note);
        metaData.removeProvider(provider);
        cache.purgeCache();
      }
    });
  }
);
