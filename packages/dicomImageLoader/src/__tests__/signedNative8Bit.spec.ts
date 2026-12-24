import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const IMPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2';
const EXPLICIT_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
const EXPLICIT_BIG_ENDIAN = '1.2.840.10008.1.2.2';

function imageFrame(overrides = {}) {
  return {
    rows: 2,
    columns: 2,
    samplesPerPixel: 1,
    bitsAllocated: 8,
    bitsStored: 8,
    pixelRepresentation: 1,
    photometricInterpretation: 'MONOCHROME2',
    ...overrides,
  };
}

/** Frame bytes as a view at a non-zero offset, as a multiframe buffer gives them. */
function frameBytes(bytes: number[], byteOffset = 0) {
  const backing = new Uint8Array(byteOffset + bytes.length);
  backing.set(bytes, byteOffset);
  return new Uint8Array(backing.buffer, byteOffset, bytes.length);
}

async function decode(frame, bytes, options = {}, transferSyntax?: string) {
  return decodeImageFrame(
    frame,
    transferSyntax ?? EXPLICIT_LITTLE_ENDIAN,
    bytes,
    {},
    { preScale: { enabled: false }, ...options }
  );
}

describe('decodeImageFrame of native signed 8 bit grayscale', () => {
  it('reads the samples as two complement values', async () => {
    const decoded = await decode(imageFrame(), frameBytes([0, 127, 128, 255]));

    expect(Array.from(decoded.pixelData)).toEqual([0, 127, -128, -1]);
    expect(decoded.smallestPixelValue).toBe(-128);
    expect(decoded.largestPixelValue).toBe(127);
  });

  it('reads them the same with Implicit VR Little Endian and a frame offset', async () => {
    const decoded = await decode(
      imageFrame(),
      frameBytes([255, 254, 1, 2], 3),
      {},
      IMPLICIT_LITTLE_ENDIAN
    );

    expect(Array.from(decoded.pixelData)).toEqual([-1, -2, 1, 2]);
  });

  it('sign extends from Bits Stored below 8', async () => {
    // Bits Stored 7: 0x40 is -64, 0x3f is 63, the unused high bit is ignored.
    const decoded = await decode(
      imageFrame({ bitsStored: 7 }),
      frameBytes([0x40, 0x3f, 0x7f, 0xc1])
    );

    expect(Array.from(decoded.pixelData)).toEqual([-64, 63, -1, -63]);
  });

  it('applies the rescale to the signed values', async () => {
    const decoded = await decode(imageFrame(), frameBytes([0, 127, 128, 255]), {
      preScale: {
        enabled: true,
        scalingParameters: {
          rescaleSlope: 2,
          rescaleIntercept: -10,
          modality: 'MR',
        },
      },
    });

    expect(Array.from(decoded.pixelData)).toEqual([-10, 244, -266, -12]);
    expect(decoded.smallestPixelValue).toBe(-266);
    expect(decoded.largestPixelValue).toBe(244);
  });

  it('writes the signed values into a volume target buffer', async () => {
    const arrayBuffer = new ArrayBuffer(4 * 4);
    const decoded = await decode(imageFrame(), frameBytes([0, 127, 128, 255]), {
      targetBuffer: { arrayBuffer, type: 'Float32Array', offset: 0 },
    });

    expect(Array.from(new Float32Array(arrayBuffer))).toEqual([
      0, 127, -128, -1,
    ]);
    expect(decoded.smallestPixelValue).toBe(-128);
  });
});

// The public decodeImageFrame also takes a raw big endian frame.
describe('decodeImageFrame of raw big endian signed 8 bit grayscale', () => {
  it('reads the samples as two complement values, also at a frame offset', async () => {
    for (const byteOffset of [0, 3]) {
      const decoded = await decode(
        imageFrame(),
        frameBytes([0, 127, 128, 255], byteOffset),
        {},
        EXPLICIT_BIG_ENDIAN
      );

      expect(Array.from(decoded.pixelData)).toEqual([0, 127, -128, -1]);
      expect(decoded.smallestPixelValue).toBe(-128);
    }
  });

  it('applies the rescale to the signed values', async () => {
    const decoded = await decode(
      imageFrame(),
      frameBytes([0, 127, 128, 255]),
      {
        preScale: {
          enabled: true,
          scalingParameters: {
            rescaleSlope: 2,
            rescaleIntercept: -10,
            modality: 'MR',
          },
        },
      },
      EXPLICIT_BIG_ENDIAN
    );

    expect(Array.from(decoded.pixelData)).toEqual([-10, 244, -266, -12]);
  });

  it('keeps unsigned grayscale and signed 16 bit grayscale as they were', async () => {
    const unsigned = await decode(
      imageFrame({ pixelRepresentation: 0 }),
      frameBytes([0, 127, 128, 255]),
      {},
      EXPLICIT_BIG_ENDIAN
    );
    const signed16 = await decode(
      imageFrame({ bitsAllocated: 16, bitsStored: 16 }),
      frameBytes([0x80, 0x00, 0xff, 0xff, 0x7f, 0xff, 0x00, 0x00]),
      {},
      EXPLICIT_BIG_ENDIAN
    );

    expect(Array.from(unsigned.pixelData)).toEqual([0, 127, 128, 255]);
    expect(Array.from(signed16.pixelData)).toEqual([-32768, -1, 32767, 0]);
  });
});

// Guards: these pass before and after the fix.
describe('decodeImageFrame of native 8 bit frames that are not signed grayscale', () => {
  it('keeps unsigned grayscale unsigned', async () => {
    const decoded = await decode(
      imageFrame({ pixelRepresentation: 0 }),
      frameBytes([0, 127, 128, 255])
    );

    expect(decoded.pixelData).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded.pixelData)).toEqual([0, 127, 128, 255]);
  });

  it('keeps RGB unsigned even when Pixel Representation says signed', async () => {
    // PS3.3 C.7.6.3.1.2 requires 0 for color; the codecs read such frames as
    // unsigned too (isSignedPixelData).
    const decoded = await decode(
      imageFrame({
        rows: 1,
        columns: 2,
        samplesPerPixel: 3,
        photometricInterpretation: 'RGB',
      }),
      frameBytes([0, 128, 255, 200, 10, 130])
    );

    expect(Array.from(decoded.pixelData)).toEqual([0, 128, 255, 200, 10, 130]);
  });

  it('keeps signed 16 bit grayscale as it was', async () => {
    const decoded = await decode(
      imageFrame({ bitsAllocated: 16, bitsStored: 16 }),
      frameBytes([0x00, 0x80, 0xff, 0xff, 0xff, 0x7f, 0x00, 0x00])
    );

    expect(Array.from(decoded.pixelData)).toEqual([-32768, -1, 32767, 0]);
  });

  it('keeps 1 bit frames unchanged', async () => {
    const decoded = await decode(
      imageFrame({ bitsAllocated: 1, bitsStored: 1, pixelRepresentation: 0 }),
      frameBytes([0, 1, 1, 0])
    );

    expect(Array.from(decoded.pixelData)).toEqual([0, 1, 1, 0]);
  });
});
