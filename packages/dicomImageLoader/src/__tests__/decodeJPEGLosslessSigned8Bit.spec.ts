import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
// JPEG Lossless goes to a JavaScript decoder, which is real here.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const JPEG_LOSSLESS_SV1 = '1.2.840.10008.1.2.4.70';
const JPEG_LOSSLESS = '1.2.840.10008.1.2.4.57';

/**
 * Encodes one grayscale frame as JPEG Lossless (ITU-T T.81 annex H) with
 * predictor 1 and point transform 0. Every difference category gets a 5 bit
 * Huffman code, which is valid for any precision up to 16.
 */
function encodeJPEGLossless(
  samples: number[],
  rows: number,
  columns: number,
  precision: number
): Uint8Array {
  const mask = (1 << precision) - 1;
  const stored = samples.map((value) => value & mask);
  const bytes: number[] = [];
  const marker = (code: number, payload: number[]) => {
    const length = payload.length + 2;
    bytes.push(0xff, code, length >> 8, length & 0xff, ...payload);
  };

  bytes.push(0xff, 0xd8);
  marker(0xc3, [
    precision,
    rows >> 8,
    rows & 0xff,
    columns >> 8,
    columns & 0xff,
    1,
    1,
    0x11,
    0,
  ]);
  const bits = new Array(16).fill(0);
  bits[4] = 17;
  marker(0xc4, [0x00, ...bits, ...Array.from({ length: 17 }, (_, i) => i)]);
  marker(0xda, [1, 1, 0x00, 1, 0, 0]);

  let accumulator = 0;
  let accumulatorBits = 0;
  const writeBits = (value: number, count: number) => {
    for (let bit = count - 1; bit >= 0; bit--) {
      accumulator = (accumulator << 1) | ((value >> bit) & 1);
      accumulatorBits++;
      if (accumulatorBits === 8) {
        bytes.push(accumulator);
        if (accumulator === 0xff) {
          bytes.push(0x00);
        }
        accumulator = 0;
        accumulatorBits = 0;
      }
    }
  };

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column;
      let prediction: number;
      if (index === 0) {
        prediction = 1 << (precision - 1);
      } else if (row === 0 || column > 0) {
        prediction = stored[index - 1];
      } else {
        prediction = stored[index - columns];
      }

      let difference = (stored[index] - prediction) & 0xffff;
      if (difference >= 0x8000) {
        difference -= 0x10000;
      }
      const magnitude = Math.abs(difference);
      const category =
        magnitude === 0 ? 0 : Math.floor(Math.log2(magnitude)) + 1;
      writeBits(category, 5);
      if (category > 0 && category < 16) {
        const extra = difference > 0 ? difference : difference - 1;
        writeBits(extra & ((1 << category) - 1), category);
      }
    }
  }
  if (accumulatorBits > 0) {
    writeBits(0xff, 8 - accumulatorBits);
  }

  bytes.push(0xff, 0xd9);

  return new Uint8Array(bytes);
}

function imageFrame(rows: number, columns: number, overrides = {}) {
  return {
    rows,
    columns,
    samplesPerPixel: 1,
    bitsAllocated: 8,
    bitsStored: 8,
    pixelRepresentation: 1,
    photometricInterpretation: 'MONOCHROME2',
    ...overrides,
  };
}

async function decode(
  frame: ReturnType<typeof imageFrame>,
  samples: number[],
  transferSyntax = JPEG_LOSSLESS_SV1
) {
  const encoded = encodeJPEGLossless(
    samples,
    frame.rows,
    frame.columns,
    frame.bitsStored
  );

  return decodeImageFrame(
    frame,
    transferSyntax,
    encoded,
    {},
    { preScale: { enabled: false } }
  );
}

describe('decodeImageFrame of JPEG Lossless signed 8 bit grayscale', () => {
  const samples = [-128, -1, 0, 127, -2, 5];

  it('decodes a signed 8 bit frame to its signed values', async () => {
    const decoded = await decode(imageFrame(2, 3), samples);

    expect(decoded.pixelData).toBeInstanceOf(Int8Array);
    expect(Array.from(decoded.pixelData)).toEqual(samples);
    expect(decoded.pixelDataLength).toBe(6);
    expect(decoded.smallestPixelValue).toBe(-128);
    expect(decoded.largestPixelValue).toBe(127);
  });

  it('decodes a signed 8 bit frame with an odd number of pixels', async () => {
    const oddSamples = [-128, -1, 0, 127, -2, 5, 64, -64, -100];
    const decoded = await decode(imageFrame(3, 3), oddSamples, JPEG_LOSSLESS);

    expect(Array.from(decoded.pixelData)).toEqual(oddSamples);
  });

  it('sign extends a signed 8 bit frame with fewer bits stored', async () => {
    const sevenBitSamples = [-64, -1, 0, 63];
    const decoded = await decode(
      imageFrame(2, 2, { bitsStored: 7 }),
      sevenBitSamples
    );

    expect(Array.from(decoded.pixelData)).toEqual(sevenBitSamples);
  });

  it('still decodes an unsigned 8 bit frame unchanged', async () => {
    const unsignedSamples = [0, 255, 128, 127, 1, 254];
    const decoded = await decode(
      imageFrame(2, 3, { pixelRepresentation: 0 }),
      unsignedSamples
    );

    expect(decoded.pixelData).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded.pixelData)).toEqual(unsignedSamples);
  });

  it('still decodes a signed 16 bit frame unchanged', async () => {
    const signedSamples = [-32768, -1000, 0, 32767, -1, 1234];
    const decoded = await decode(
      imageFrame(2, 3, { bitsAllocated: 16, bitsStored: 16 }),
      signedSamples
    );

    expect(decoded.pixelData).toBeInstanceOf(Int16Array);
    expect(Array.from(decoded.pixelData)).toEqual(signedSamples);
  });

  it('still decodes an unsigned 16 bit frame unchanged', async () => {
    const unsignedSamples = [0, 65535, 4095, 32768, 1, 12];
    const decoded = await decode(
      imageFrame(2, 3, {
        bitsAllocated: 16,
        bitsStored: 16,
        pixelRepresentation: 0,
      }),
      unsignedSamples
    );

    expect(decoded.pixelData).toBeInstanceOf(Uint16Array);
    expect(Array.from(decoded.pixelData)).toEqual(unsignedSamples);
  });
});
