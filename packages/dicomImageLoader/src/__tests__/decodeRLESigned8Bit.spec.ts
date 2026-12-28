import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const RLE_LOSSLESS = '1.2.840.10008.1.2.5';

function imageFrame(overrides = {}) {
  return {
    rows: 2,
    columns: 2,
    samplesPerPixel: 1,
    bitsAllocated: 8,
    bitsStored: 8,
    pixelRepresentation: 1,
    planarConfiguration: 0,
    photometricInterpretation: 'MONOCHROME2',
    ...overrides,
  };
}

/**
 * Builds an RLE Lossless frame (PS3.5 G.3): a 64 byte header with the segment
 * count and offsets, then the encoded segments.
 */
function rleEncodedFrame(encodedSegments: number[][]) {
  const header = new DataView(new ArrayBuffer(64));
  header.setUint32(0, encodedSegments.length, true);

  const body: number[] = [];
  encodedSegments.forEach((segment, index) => {
    header.setUint32((index + 1) * 4, 64 + body.length, true);
    body.push(...segment);
  });

  const frame = new Uint8Array(64 + body.length);
  frame.set(new Uint8Array(header.buffer), 0);
  frame.set(body, 64);

  return frame;
}

/** One literal run per segment: header byte n copies the next n + 1 bytes. */
function rleFrame(segments: number[][]) {
  return rleEncodedFrame(
    segments.map((segment) => [segment.length - 1, ...segment])
  );
}

async function decode(frame, bytes, options = {}) {
  return decodeImageFrame(
    frame,
    RLE_LOSSLESS,
    bytes,
    {},
    {
      preScale: { enabled: false },
      ...options,
    }
  );
}

describe('decodeImageFrame of RLE signed 8 bit grayscale', () => {
  it("reads the samples as two's complement values", async () => {
    const decoded = await decode(imageFrame(), rleFrame([[0, 127, 128, 255]]));

    expect(Array.from(decoded.pixelData)).toEqual([0, 127, -128, -1]);
    expect(decoded.smallestPixelValue).toBe(-128);
    expect(decoded.largestPixelValue).toBe(127);
  });

  it('reads replicate runs as signed too', async () => {
    // 0xfd repeats the next byte 4 times.
    const bytes = rleEncodedFrame([[0xfd, 0xfe]]);

    const decoded = await decode(imageFrame(), bytes);

    expect(Array.from(decoded.pixelData)).toEqual([-2, -2, -2, -2]);
  });

  it('reads them as signed when Planar Configuration is set', async () => {
    const decoded = await decode(
      imageFrame({ planarConfiguration: 1 }),
      rleFrame([[255, 254, 1, 2]])
    );

    expect(Array.from(decoded.pixelData)).toEqual([-1, -2, 1, 2]);
  });

  it('sign extends from Bits Stored below 8', async () => {
    // Bits Stored 7: 0x40 is -64, 0x3f is 63, the unused high bit is ignored.
    const decoded = await decode(
      imageFrame({ bitsStored: 7 }),
      rleFrame([[0x40, 0x3f, 0x7f, 0xc1]])
    );

    expect(Array.from(decoded.pixelData)).toEqual([-64, 63, -1, -63]);
  });

  it('applies the rescale to the signed values', async () => {
    const decoded = await decode(imageFrame(), rleFrame([[0, 127, 128, 255]]), {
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
    const decoded = await decode(imageFrame(), rleFrame([[0, 127, 128, 255]]), {
      targetBuffer: { arrayBuffer, type: 'Float32Array', offset: 0 },
    });

    expect(Array.from(new Float32Array(arrayBuffer))).toEqual([
      0, 127, -128, -1,
    ]);
    expect(decoded.smallestPixelValue).toBe(-128);
  });
});

// Guards: these pass before and after the fix.
describe('decodeImageFrame of RLE frames that are not signed 8 bit grayscale', () => {
  it('keeps unsigned grayscale unsigned', async () => {
    const decoded = await decode(
      imageFrame({ pixelRepresentation: 0 }),
      rleFrame([[0, 127, 128, 255]])
    );

    expect(decoded.pixelData).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded.pixelData)).toEqual([0, 127, 128, 255]);
  });

  it('keeps RGB unsigned even when Pixel Representation says signed', async () => {
    // PS3.3 C.7.6.3.1.2 requires 0 for color (isSignedPixelData).
    const decoded = await decode(
      imageFrame({
        rows: 1,
        columns: 2,
        samplesPerPixel: 3,
        photometricInterpretation: 'RGB',
      }),
      rleFrame([
        [0, 200],
        [128, 10],
        [255, 130],
      ])
    );

    expect(Array.from(decoded.pixelData)).toEqual([0, 128, 255, 200, 10, 130]);
  });

  it('keeps signed 16 bit grayscale as it was', async () => {
    // Segment 0 holds the high bytes, segment 1 the low bytes.
    const decoded = await decode(
      imageFrame({ bitsAllocated: 16, bitsStored: 16 }),
      rleFrame([
        [0x80, 0xff, 0x7f, 0x00],
        [0x00, 0xff, 0xff, 0x00],
      ])
    );

    expect(Array.from(decoded.pixelData)).toEqual([-32768, -1, 32767, 0]);
  });

  it('keeps 1 bit frames unchanged', async () => {
    const decoded = await decode(
      imageFrame({ bitsAllocated: 1, bitsStored: 1, pixelRepresentation: 0 }),
      rleFrame([[0b0110]])
    );

    expect(Array.from(decoded.pixelData)).toEqual([0, 1, 1, 0]);
  });
});
