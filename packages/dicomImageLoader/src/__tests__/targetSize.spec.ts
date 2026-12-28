import { decodeImageFrame } from '../decodeImageFrameWorker';

// Only the little-endian and the RLE decoder run here. The WASM loaders
// require a browser.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLossless', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const SIZE = 8;

/** The values of a frame, one after another, from a function of the pixel. */
function pixels(
  value: (x: number, y: number) => number[],
  { rows = SIZE, columns = SIZE, planar = false } = {}
): number[] {
  const samples = Array.from({ length: rows * columns }, (_, i) =>
    value(i % columns, Math.floor(i / columns))
  );

  return planar
    ? samples[0].flatMap((_, s) => samples.map((pixel) => pixel[s]))
    : samples.flat();
}

const rgb = (x: number, y: number) => [10 * x, 10 * y, 200];
const gray = (x: number, y: number) => [16 * x + y];

function decode(
  values: number[],
  targetBuffer: Record<string, unknown> | undefined,
  frame: Record<string, unknown> = {}
) {
  return decodeImageFrame(
    {
      rows: SIZE,
      columns: SIZE,
      samplesPerPixel: 3,
      planarConfiguration: 0,
      photometricInterpretation: 'RGB',
      bitsAllocated: 8,
      bitsStored: 8,
      pixelRepresentation: 0,
      ...frame,
    },
    '1.2.840.10008.1.2.1',
    Uint8Array.from(values),
    {},
    { targetBuffer }
  );
}

const grayFrame = {
  samplesPerPixel: 1,
  planarConfiguration: undefined,
  photometricInterpretation: 'MONOCHROME2',
};
// Each pixel of the small frame is a pixel of the large one.
const source = (index: number, count: number) =>
  Math.floor((index * (SIZE - 1)) / (count - 1));

describe('a frame decoded at the size of the target buffer', () => {
  it.each([
    ['smaller', 4, 4],
    ['larger', 16, 12],
    ['with another shape', 5, 11],
  ])('keeps the colors of an RGB frame %s', async (_, rows, columns) => {
    const small = (x: number, y: number) =>
      rgb(source(x, columns), source(y, rows));

    for (const planar of [false, true]) {
      for (const offset of [undefined, 0]) {
        const frame = await decode(
          pixels(rgb, { planar }),
          { type: 'Uint8Array', rows, columns, offset },
          { planarConfiguration: planar ? 1 : 0 }
        );

        expect(frame).toMatchObject({ rows, columns });
        expect(frame.pixelDataLength).toBe(rows * columns * 3);
        expect(Array.from(frame.pixelData)).toEqual(
          pixels(small, { rows, columns, planar })
        );
      }
    }
  });

  it('copies palette indices, and refuses to take their mean', async () => {
    const palette = {
      ...grayFrame,
      photometricInterpretation: 'PALETTE COLOR',
    };
    const target = { type: 'Uint8Array', rows: 4, columns: 4 };
    const frame = await decode(pixels(gray), target, palette);

    expect(Array.from(frame.pixelData)).toEqual(
      pixels((x, y) => gray(source(x, 4), source(y, 4)), {
        rows: 4,
        columns: 4,
      })
    );
    await expect(
      decode(pixels(gray), { ...target, scalingType: 'bilinear' }, palette)
    ).rejects.toThrow(/PALETTE COLOR/);
  });

  it('takes the mean of neighbors with bilinear scaling, for a gray frame only', async () => {
    const target = {
      type: 'Float32Array',
      rows: 15,
      columns: 15,
      scalingType: 'bilinear',
    };
    const even = (x: number, y: number) => [16 * x + 2 * y];
    const frame = await decode(pixels(even), target, grayFrame);

    // Every second pixel is one of the source, and the others are halfway.
    expect(Array.from(frame.pixelData)).toEqual(
      pixels((x, y) => [8 * x + y], { rows: 15, columns: 15 })
    );
    expect(frame).toMatchObject({
      rows: 15,
      columns: 15,
      smallestPixelValue: 0,
      largestPixelValue: 126,
    });
    await expect(decode(pixels(rgb), target)).rejects.toThrow(
      /samplesPerPixel/
    );
  });

  it.each([
    ['rows', { rows: 4 }, 4, SIZE],
    ['columns', { columns: 4 }, SIZE, 4],
    ['rows of the image', { rows: SIZE }, SIZE, SIZE],
    ['no size', {}, SIZE, SIZE],
  ])(
    'keeps the other dimension with only %s',
    async (_, size, rows, columns) => {
      const frame = await decode(
        pixels(gray),
        { type: 'Uint8Array', ...size },
        grayFrame
      );

      expect(frame).toMatchObject({ rows, columns });
      expect(Array.from(frame.pixelData)).toEqual(
        pixels((x, y) => gray(source(x, columns), source(y, rows)), {
          rows,
          columns,
        })
      );
    }
  );

  it('writes the resized frame into the buffer of the caller', async () => {
    const out = new Uint8Array(4 * 4 * 3 + 2).fill(13);
    const frame = await decode(pixels(rgb), {
      type: 'Uint8Array',
      rows: 4,
      columns: 4,
      arrayBuffer: out.buffer,
      offset: 1,
      length: 48,
    });

    expect(frame.pixelData.buffer).toBe(out.buffer);
    expect(Array.from(out)).toEqual([
      13,
      ...pixels((x, y) => rgb(source(x, 4), source(y, 4)), {
        rows: 4,
        columns: 4,
      }),
      13,
    ]);
  });

  it('leaves a frame with subsampled colors at its size', async () => {
    const values = Array.from({ length: SIZE * SIZE * 2 }, (_, i) => i);
    const frame = await decode(
      values,
      { type: 'Uint8Array', rows: 4, columns: 4 },
      { photometricInterpretation: 'YBR_FULL_422' }
    );

    expect(frame).toMatchObject({ rows: SIZE, columns: SIZE });
    expect(Array.from(frame.pixelData)).toEqual(values);
  });
});
