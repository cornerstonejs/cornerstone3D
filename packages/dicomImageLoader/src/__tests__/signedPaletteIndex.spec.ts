import { decodeImageFrame } from '../decodeImageFrameWorker';
import convertPaletteColor from '../imageLoader/colorSpaceConverters/convertPALETTECOLOR';

// The worker imports every decoder, and the WASM ones don't load under jest.
jest.mock('../shared/decoders/decodeJPEGBaseline8Bit', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGLS', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEG2000', () => jest.fn());
jest.mock('../shared/decoders/decodeHTJ2K', () => jest.fn());
jest.mock('../shared/decoders/decodeJPEGXL', () => jest.fn());

const LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
const BIG_ENDIAN = '1.2.840.10008.1.2.2';
const RLE = '1.2.840.10008.1.2.5';

const ramp = Array.from({ length: 256 }, (_, index) => index);
const reversed = [...ramp].reverse();
const INDICES = [0, 1, 127, 128, 200, 255];

function paletteFrame(overrides = {}) {
  return {
    rows: 2,
    columns: 3,
    samplesPerPixel: 1,
    photometricInterpretation: 'PALETTE COLOR',
    planarConfiguration: 0,
    bitsAllocated: 8,
    bitsStored: 8,
    highBit: 7,
    // Some files mark their indices as signed.
    pixelRepresentation: 1,
    redPaletteColorLookupTableDescriptor: [256, 0, 8],
    greenPaletteColorLookupTableDescriptor: [256, 0, 8],
    bluePaletteColorLookupTableDescriptor: [256, 0, 8],
    redPaletteColorLookupTableData: ramp,
    greenPaletteColorLookupTableData: reversed,
    bluePaletteColorLookupTableData: ramp,
    ...overrides,
  };
}

/** One RLE segment that holds the bytes as one literal run. */
function encodeRLE(bytes: number[]) {
  const header = new Uint8Array(64);
  const view = new DataView(header.buffer);
  view.setUint32(0, 1, true);
  view.setUint32(4, 64, true);
  const run = [bytes.length - 1, ...bytes];

  return Uint8Array.from([
    ...header,
    ...run,
    ...(run.length % 2 ? [0x80] : []),
  ]);
}

function colorsOf(frame, useRGBA = false) {
  const colors = new Uint8ClampedArray(6 * (useRGBA ? 4 : 3));
  convertPaletteColor(frame, colors, useRGBA);

  return Array.from(colors);
}

async function decode(frame, transferSyntax: string, bytes: Uint8Array) {
  return decodeImageFrame(
    frame,
    transferSyntax,
    bytes,
    {},
    { preScale: { enabled: false } }
  );
}

const expected = INDICES.flatMap((index) => [index, 255 - index, index]);

describe('the index of a palette color pixel that is marked as signed', () => {
  it.each([
    ['little endian', LITTLE_ENDIAN, Uint8Array.from(INDICES)],
    ['big endian', BIG_ENDIAN, Uint8Array.from(INDICES)],
    ['RLE', RLE, encodeRLE(INDICES)],
  ])('reaches the upper half of the table: %s', async (_name, syntax, data) => {
    const decoded = await decode(paletteFrame(), syntax, data);

    expect(colorsOf(decoded)).toEqual(expected);
  });

  it('reaches the upper half of the table for RGBA colors', () => {
    const frame = paletteFrame({ pixelData: Int8Array.from(INDICES) });

    expect(colorsOf(frame, true)).toEqual(
      INDICES.flatMap((index) => [index, 255 - index, index, 255])
    );
  });

  it('has the stored bits only', async () => {
    const decoded = await decode(
      paletteFrame({ bitsStored: 7, highBit: 6 }),
      LITTLE_ENDIAN,
      Uint8Array.of(0, 1, 63, 64, 100, 127)
    );

    expect(colorsOf(decoded).filter((_, i) => i % 3 === 0)).toEqual([
      0, 1, 63, 64, 100, 127,
    ]);
  });

  it('has 16 bits for a table of more than 32768 entries', async () => {
    const table = Array.from({ length: 65536 }, (_, index) => index);
    const indices = Uint16Array.of(0, 0x0100, 0x7fff, 0x8000, 0xc000, 0xffff);
    const decoded = await decode(
      paletteFrame({
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        redPaletteColorLookupTableDescriptor: [65536, 0, 16],
        redPaletteColorLookupTableData: table,
        greenPaletteColorLookupTableData: table,
        bluePaletteColorLookupTableData: table,
      }),
      LITTLE_ENDIAN,
      new Uint8Array(indices.buffer)
    );

    expect(colorsOf(decoded).filter((_, i) => i % 3 === 0)).toEqual([
      0, 0x01, 0x7f, 0x80, 0xc0, 0xff,
    ]);
  });

  it('stays negative for a table that starts at a negative value', () => {
    const frame = paletteFrame({
      pixelData: Int8Array.of(-128, -127, -1, 0, 1, 127),
      redPaletteColorLookupTableDescriptor: [256, -128, 8],
    });

    expect(colorsOf(frame).filter((_, i) => i % 3 === 0)).toEqual([
      0, 1, 127, 128, 129, 255,
    ]);
  });
});
