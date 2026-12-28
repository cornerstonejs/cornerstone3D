import { decodeImageFrame } from '../decodeImageFrameWorker';

// The worker imports every decoder, and the WASM ones don't load under jest.
// JPEG Lossless goes to a JavaScript decoder, which is real here.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const JPEG_LOSSLESS_SV1 = '1.2.840.10008.1.2.4.70';

interface Scan {
  rows: number;
  columns: number;
  precision: number;
  components?: number;
  pointTransform?: number;
  /** An AC table without codes, in the segment of the DC table or in its own. */
  acTable?: 'none' | 'shared' | 'own';
}

/**
 * Encodes a frame as JPEG Lossless (ITU-T T.81 annex H) with predictor 1 and
 * interleaved components. Every difference category gets a 5 bit Huffman code.
 */
function encodeJPEGLossless(samples: number[], scan: Scan): Uint8Array {
  const { rows, columns, precision } = scan;
  const { components = 1, pointTransform = 0, acTable = 'none' } = scan;
  const mask = (1 << precision) - 1;
  const stored = samples.map((value) => (value & mask) >> pointTransform);
  const ids = Array.from({ length: components }, (_, index) => index + 1);
  const bytes: number[] = [0xff, 0xd8];
  const marker = (code: number, payload: number[]) => {
    const length = payload.length + 2;
    bytes.push(0xff, code, length >> 8, length & 0xff, ...payload);
  };

  const counts = new Array(16).fill(0);
  counts[4] = 17;
  const dcTable = [0x00, ...counts, ...Array.from({ length: 17 }, (_, i) => i)];
  const emptyACTable = [0x10, ...new Array(16).fill(0)];

  marker(0xe0, [0x4a, 0xff, 0xc4, 0x00]);
  marker(0xc4, acTable === 'shared' ? [...dcTable, ...emptyACTable] : dcTable);
  marker(0xc3, [
    precision,
    rows >> 8,
    rows & 0xff,
    columns >> 8,
    columns & 0xff,
    components,
    ...ids.flatMap((id) => [id, 0x11, 0]),
  ]);
  if (acTable === 'own') {
    marker(0xc4, emptyACTable);
  }
  marker(0xda, [
    components,
    ...ids.flatMap((id) => [id, 0x00]),
    1,
    0,
    pointTransform,
  ]);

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

  for (let pixel = 0; pixel < rows * columns; pixel++) {
    for (let component = 0; component < components; component++) {
      const index = pixel * components + component;
      let prediction = 1 << (precision - pointTransform - 1);
      if (pixel % columns > 0) {
        prediction = stored[index - components];
      } else if (pixel > 0) {
        prediction = stored[index - columns * components];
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
  while (accumulatorBits > 0) {
    writeBits(1, 1);
  }
  bytes.push(0xff, 0xd9);

  return new Uint8Array(bytes);
}

async function decode(samples: number[], scan: Scan, overrides = {}) {
  const { rows, columns, precision, components = 1 } = scan;
  const encoded = encodeJPEGLossless(samples, scan);
  // A frame of a file is a view into the bytes of the file.
  const file = new Uint8Array(encoded.length + 20).fill(0xc4);
  file.set(encoded, 7);
  const before = file.slice();

  const decoded = await decodeImageFrame(
    {
      rows,
      columns,
      samplesPerPixel: components,
      bitsAllocated: precision > 8 ? 16 : 8,
      bitsStored: precision,
      pixelRepresentation: 0,
      planarConfiguration: 0,
      photometricInterpretation: components === 3 ? 'RGB' : 'MONOCHROME2',
      ...overrides,
    },
    JPEG_LOSSLESS_SV1,
    file.subarray(7, 7 + encoded.length),
    {},
    { preScale: { enabled: false } }
  );

  // The cache of the file keeps the frame for a later load.
  expect(file).toEqual(before);

  return decoded;
}

describe('decodeImageFrame of JPEG Lossless with a point transform', () => {
  const rows = 6;
  const columns = 7;
  const numPixels = rows * columns;
  const ramp = (from: number, to: number) =>
    Array.from({ length: numPixels }, (_, index) =>
      Math.round(from + ((to - from) * index) / (numPixels - 1))
    );

  it.each([0, 1, 2, 5])(
    'gives the 16 bit samples back without the %i low bits that the encoder dropped',
    async (pointTransform) => {
      // The range of the reported file (#757).
      const samples = ramp(8192, 24148);
      const decoded = await decode(samples, {
        rows,
        columns,
        precision: 16,
        pointTransform,
      });
      const step = 1 << pointTransform;

      expect(decoded.pixelData).toBeInstanceOf(Uint16Array);
      expect(Array.from(decoded.pixelData)).toEqual(
        samples.map((value) => value - (value % step))
      );
      expect(decoded.smallestPixelValue).toBe(8192);
    }
  );

  it.each([
    ['8 bit samples', 8, 1],
    // 9 - 2 bits fit in a byte, and the samples still have two.
    ['samples of 9 bits', 9, 2],
    ['samples of 12 bits', 12, 3],
  ])('gives %s back', async (_name, precision, pointTransform) => {
    const samples = ramp(0, (1 << precision) - 1);
    const decoded = await decode(samples, {
      rows,
      columns,
      precision,
      pointTransform,
    });
    const step = 1 << pointTransform;

    expect(Array.from(decoded.pixelData)).toEqual(
      samples.map((value) => value - (value % step))
    );
  });

  it('gives signed 16 bit samples back', async () => {
    const samples = ramp(-32768, 32764);
    const decoded = await decode(
      samples,
      { rows, columns, precision: 16, pointTransform: 2 },
      { pixelRepresentation: 1 }
    );

    expect(decoded.pixelData).toBeInstanceOf(Int16Array);
    expect(Array.from(decoded.pixelData)).toEqual(
      samples.map((value) => value & ~3)
    );
  });
});

describe('decodeImageFrame of color JPEG Lossless', () => {
  const rows = 5;
  const columns = 9;
  const colors = Array.from({ length: rows * columns }, (_, index) => [
    (index * 5) % 256,
    255 - ((index * 3) % 256),
    (index * index) % 256,
  ]).flat();

  // Ultrasound files declare AC tables that a lossless scan has no use for (#1116).
  it.each(['none', 'shared', 'own'] as const)(
    'gives every component back with an empty AC table: %s',
    async (acTable) => {
      const decoded = await decode(colors, {
        rows,
        columns,
        precision: 8,
        components: 3,
        acTable,
      });

      expect(decoded.pixelData).toBeInstanceOf(Uint8Array);
      expect(Array.from(decoded.pixelData)).toEqual(colors);
    }
  );

  it('gives every component back with an AC table and a point transform', async () => {
    const decoded = await decode(colors, {
      rows,
      columns,
      precision: 8,
      components: 3,
      acTable: 'shared',
      pointTransform: 1,
    });

    expect(Array.from(decoded.pixelData)).toEqual(
      colors.map((value) => value & ~1)
    );
  });

  it('leaves the AC table of a grayscale frame without effect', async () => {
    const samples = colors.slice(0, rows * columns);
    const decoded = await decode(samples, {
      rows,
      columns,
      precision: 8,
      acTable: 'shared',
    });

    expect(Array.from(decoded.pixelData)).toEqual(samples);
  });
});
