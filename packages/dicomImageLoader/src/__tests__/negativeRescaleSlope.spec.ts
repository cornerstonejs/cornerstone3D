import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';

/** Decodes a 1 row, 16 bit, unsigned little endian frame with prescaling. */
async function decodeScaled(
  storedValues: number[],
  scalingParameters: Record<string, unknown>,
  targetBuffer?: Record<string, unknown>
) {
  const imageFrame = {
    rows: 1,
    columns: storedValues.length,
    samplesPerPixel: 1,
    bitsAllocated: 16,
    bitsStored: 16,
    pixelRepresentation: 0,
    photometricInterpretation: 'MONOCHROME2',
  };
  const pixelData = new Uint8Array(new Uint16Array(storedValues).buffer);

  return decodeImageFrame(
    imageFrame,
    EXPLICIT_LITTLE_ENDIAN,
    pixelData,
    {},
    {
      preScale: { enabled: true, scalingParameters },
      allowFloatRendering: true,
      targetBuffer,
    }
  );
}

describe('decodeImageFrame with a negative rescale slope', () => {
  it('keeps the rescaled values of a slope of -1', async () => {
    const decoded = await decodeScaled([0, 100, 1000], {
      rescaleSlope: -1,
      rescaleIntercept: 0,
      modality: 'MR',
    });

    expect(Array.from(decoded.pixelData)).toEqual([0, -100, -1000]);
    expect(decoded.smallestPixelValue).toBe(-1000);
    expect(decoded.largestPixelValue).toBe(0);
  });

  it('keeps the rescaled values of a slope of -1 with a positive intercept', async () => {
    const decoded = await decodeScaled([0, 400, 1000], {
      rescaleSlope: -1,
      rescaleIntercept: 1000,
      modality: 'MR',
    });

    expect(Array.from(decoded.pixelData)).toEqual([1000, 600, 0]);
    expect(decoded.smallestPixelValue).toBe(0);
    expect(decoded.largestPixelValue).toBe(1000);
  });

  it('reports the scaled range in order for a negative non-integer slope', async () => {
    const decoded = await decodeScaled([2, 4, 6], {
      rescaleSlope: -0.5,
      rescaleIntercept: 0,
      modality: 'MR',
    });

    expect(Array.from(decoded.pixelData)).toEqual([-1, -2, -3]);
    expect(decoded.smallestPixelValue).toBe(-3);
    expect(decoded.largestPixelValue).toBe(-1);
  });

  it('writes into an Int16Array target buffer that fits the rescaled values', async () => {
    const arrayBuffer = new ArrayBuffer(3 * Int16Array.BYTES_PER_ELEMENT);
    const decoded = await decodeScaled(
      [0, 100, 1000],
      { rescaleSlope: -1, rescaleIntercept: 0, modality: 'MR' },
      { type: 'Int16Array', arrayBuffer }
    );

    // The decoded pixels live in the caller's target buffer.
    expect(decoded.pixelData).toBeInstanceOf(Int16Array);
    expect(decoded.pixelData.buffer).toBe(arrayBuffer);
    expect(Array.from(new Int16Array(arrayBuffer))).toEqual([0, -100, -1000]);
  });

  it('keeps the scaled values of a negative RTDOSE dose grid scaling', async () => {
    const decoded = await decodeScaled([1, 100, 1000], {
      rescaleSlope: 1,
      rescaleIntercept: 0,
      modality: 'RTDOSE',
      doseGridScaling: -1,
    });

    expect(Array.from(decoded.pixelData)).toEqual([-1, -100, -1000]);
    expect(decoded.smallestPixelValue).toBe(-1000);
    expect(decoded.largestPixelValue).toBe(-1);
  });

  // Guards: positive slopes keep working the way they did.
  it('keeps a CT style positive slope and negative intercept', async () => {
    const decoded = await decodeScaled([0, 1024, 2048], {
      rescaleSlope: 1,
      rescaleIntercept: -1024,
      modality: 'CT',
    });

    expect(decoded.pixelData).toBeInstanceOf(Int16Array);
    expect(Array.from(decoded.pixelData)).toEqual([-1024, 0, 1024]);
    expect(decoded.smallestPixelValue).toBe(-1024);
    expect(decoded.largestPixelValue).toBe(1024);
  });

  it('keeps PT SUV scaling with a positive slope', async () => {
    const decoded = await decodeScaled([0, 10, 20], {
      rescaleSlope: 2,
      rescaleIntercept: 0,
      modality: 'PT',
      suvbw: 0.5,
    });

    expect(Array.from(decoded.pixelData)).toEqual([0, 10, 20]);
    expect(decoded.smallestPixelValue).toBe(0);
    expect(decoded.largestPixelValue).toBe(20);
  });

  it('maps every pixel to the intercept for a slope of 0', async () => {
    const decoded = await decodeScaled([0, 10, 20], {
      rescaleSlope: 0,
      rescaleIntercept: 5,
      modality: 'MR',
    });

    expect(Array.from(decoded.pixelData)).toEqual([5, 5, 5]);
    expect(decoded.smallestPixelValue).toBe(5);
    expect(decoded.largestPixelValue).toBe(5);
  });

  it('keeps a single pixel frame with a negative slope', async () => {
    const decoded = await decodeScaled([7], {
      rescaleSlope: -2,
      rescaleIntercept: 0,
      modality: 'MR',
    });

    expect(Array.from(decoded.pixelData)).toEqual([-14]);
    expect(decoded.smallestPixelValue).toBe(-14);
    expect(decoded.largestPixelValue).toBe(-14);
  });
});
