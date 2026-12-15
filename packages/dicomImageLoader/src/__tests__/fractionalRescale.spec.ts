import { decodeImageFrame } from '../decodeImageFrameWorker';

// Only the little-endian decoder runs here. The WASM loaders require a browser.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const stored = [0, 1, 2, 3, 5, 6, 9, 10];

async function decode(options = {}) {
  return decodeImageFrame(
    {
      rows: 1,
      columns: stored.length,
      samplesPerPixel: 1,
      photometricInterpretation: 'MONOCHROME2',
      bitsAllocated: 16,
      bitsStored: 16,
      pixelRepresentation: 0,
    },
    '1.2.840.10008.1.2.1',
    new Uint8Array(Uint16Array.from(stored).buffer),
    {},
    {
      preScale: {
        enabled: true,
        scalingParameters: {
          modality: 'CT',
          rescaleSlope: 0.5,
          rescaleIntercept: -2,
        },
      },
      ...options,
    }
  );
}

describe('5.29 fractional rescale in the worker', () => {
  // Both extrema are integers, so an extrema check alone would truncate
  // the inner pixels. A requested integer buffer must not change the result.
  it.each([
    ['the default buffer', {}],
    [
      'a requested integer target',
      { targetBuffer: { type: 'Int16Array', length: stored.length } },
    ],
  ] as const)('retains fractions with %s', async (_, options) => {
    const frame = await decode(options);
    expect(frame.pixelData).toBeInstanceOf(Float32Array);
    expect(Array.from(frame.pixelData)).toEqual([
      -2, -1.5, -1, -0.5, 0.5, 1, 2.5, 3,
    ]);
    expect(frame).toMatchObject({
      smallestPixelValue: -2,
      largestPixelValue: 3,
      preScale: { scaled: true },
    });
  });

  it('keeps raw pixels when float rendering is unavailable', async () => {
    const frame = await decode({ allowFloatRendering: false });
    expect(Array.from(frame.pixelData)).toEqual(stored);
    expect(frame.preScale?.scaled).toBeFalsy();
  });
});
