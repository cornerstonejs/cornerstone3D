/** @jest-environment node */
import path from 'path';
import openJpegFactory from '@cornerstonejs/codec-openjpeg/wasmjs';
import openJphFactory from '@cornerstonejs/codec-openjph/wasmjs';
import { decodeImageFrame } from '../decodeImageFrameWorker';

// JPEG 2000 and HTJ2K are the real codecs here; the others don't load.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const size = 64;
const modules = path.resolve(
  __dirname,
  '../../../../node_modules/@cornerstonejs'
);
const openJpegPath = path.join(modules, 'codec-openjpeg/dist');
const openJphPath = path.join(modules, 'codec-openjph/dist');

const codecs = {
  'JPEG 2000': {
    transferSyntax: '1.2.840.10008.1.2.4.90',
    wasmBasePath: openJpegPath,
    encoder: async () => {
      const codec = await openJpegFactory({
        locateFile: (f) => path.join(openJpegPath, f),
      });
      return new codec.J2KEncoder();
    },
  },
  HTJ2K: {
    transferSyntax: '1.2.840.10008.1.2.4.201',
    wasmBasePath: openJphPath,
    encoder: async () => {
      const codec = await openJphFactory({
        locateFile: (f) => path.join(openJphPath, f),
      });
      return new codec.HTJ2KEncoder();
    },
  },
};

/** Encodes samples losslessly, in a codestream marked signed or unsigned. */
async function encode(name, samples, bitsPerSample, isSigned) {
  const encoder = await codecs[name].encoder();
  const mask = 2 ** bitsPerSample - 1;
  const stored =
    bitsPerSample > 8
      ? Uint16Array.from(samples, (v: number) => (isSigned ? v : v & mask))
      : Uint8Array.from(samples, (v: number) => v & mask);
  encoder
    .getDecodedBuffer({
      width: size,
      height: size,
      bitsPerSample,
      componentCount: 1,
      isSigned,
      isUsingColorTransform: false,
    })
    .set(new Uint8Array(stored.buffer));
  encoder.encode();

  return new Uint8Array(encoder.getEncodedBuffer());
}

async function decode(name, bytes, frame, preScale = { enabled: false }) {
  const { transferSyntax, wasmBasePath } = codecs[name];
  const decoded = await decodeImageFrame(
    {
      rows: size,
      columns: size,
      samplesPerPixel: 1,
      bitsAllocated: 16,
      bitsStored: 16,
      photometricInterpretation: 'MONOCHROME2',
      ...frame,
    },
    transferSyntax,
    bytes,
    { wasmBasePath },
    { preScale }
  );

  return decoded;
}

/** Values over the whole range of the given number of bits. */
function ramp(bits: number, signed: boolean) {
  const count = size * size;
  const low = signed ? -(2 ** (bits - 1)) : 0;
  return Array.from(
    { length: count },
    (_, i) => low + Math.round((i / (count - 1)) * (2 ** bits - 1))
  );
}

// JPEG 2000 reports the headers it reads on the console.
beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterAll(() => jest.restoreAllMocks());

describe.each(Object.keys(codecs))('%s signedness', (name) => {
  it.each([
    [16, 16],
    [16, 12],
    [8, 8],
  ])(
    'comes from Pixel Representation when the codestream says unsigned (%i allocated, %i stored)',
    async (bitsAllocated, bitsStored) => {
      const samples = ramp(bitsStored, true);
      const bytes = await encode(name, samples, bitsStored, false);

      const decoded = await decode(name, bytes, {
        bitsAllocated,
        bitsStored,
        pixelRepresentation: 1,
      });

      expect(Array.from(decoded.pixelData)).toEqual(samples);
      expect(decoded.smallestPixelValue).toBe(-(2 ** (bitsStored - 1)));
      expect(decoded.largestPixelValue).toBe(2 ** (bitsStored - 1) - 1);
    }
  );

  it('gives the rescale the signed values', async () => {
    const samples = ramp(12, true);
    const bytes = await encode(name, samples, 12, false);

    const decoded = await decode(
      name,
      bytes,
      { bitsStored: 12, pixelRepresentation: 1 },
      {
        enabled: true,
        scalingParameters: {
          rescaleSlope: 2,
          rescaleIntercept: -10,
          modality: 'MR',
        },
      } as never
    );

    expect(Array.from(decoded.pixelData)).toEqual(
      samples.map((value) => value * 2 - 10)
    );
  });

  // Guards: these pass before and after the fix.
  it('stays exact when the codestream and the data set agree', async () => {
    for (const signed of [true, false]) {
      const samples = ramp(16, signed);
      const bytes = await encode(name, samples, 16, signed);

      const decoded = await decode(name, bytes, {
        pixelRepresentation: signed ? 1 : 0,
      });

      expect(Array.from(decoded.pixelData)).toEqual(samples);
    }
  });

  it('comes from the codestream when the data set has no Pixel Representation', async () => {
    const samples = ramp(16, true);
    const bytes = await encode(name, samples, 16, true);

    const decoded = await decode(name, bytes, {});

    expect(Array.from(decoded.pixelData)).toEqual(samples);
  });
});
