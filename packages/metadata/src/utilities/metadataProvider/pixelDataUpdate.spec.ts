import { pixelDataUpdate } from './pixelDataUpdate';

describe('pixelDataUpdate', () => {
  it('normalizes a negative Pixel Padding Range Limit into pixelPaddingRangeLimit', () => {
    const basePixelData = {
      pixelRepresentation: 1,
      pixelPaddingValue: -2000,
      pixelPaddingRangeLimit: -1024,
    };

    const result = pixelDataUpdate(
      () => basePixelData,
      'imageId',
      undefined,
      undefined
    );

    expect(result.pixelPaddingValue).toBe(-2000 & 0xffff);
    expect(result.pixelPaddingRangeLimit).toBe(-1024 & 0xffff);
  });

  describe('a palette table of 8-bit entries', () => {
    const tableOf = (entries: number, data: unknown) => {
      const descriptor = [entries, 0, 8];

      return pixelDataUpdate(
        () => ({
          redPaletteColorLookupTableDescriptor: descriptor,
          greenPaletteColorLookupTableDescriptor: descriptor,
          bluePaletteColorLookupTableDescriptor: descriptor,
          redPaletteColorLookupTableData: data,
          greenPaletteColorLookupTableData: data,
          bluePaletteColorLookupTableData: data,
        }),
        'imageId',
        undefined,
        undefined
      ).redPaletteColorLookupTableData;
    };

    it.each([
      ['an array of one buffer', (bytes: Uint8Array) => [bytes.buffer]],
      ['a buffer', (bytes: Uint8Array) => bytes.buffer],
      ['a view', (bytes: Uint8Array) => bytes],
      [
        'inline binary',
        (bytes: Uint8Array) => ({
          InlineBinary: btoa(String.fromCharCode(...bytes)),
        }),
      ],
    ])('leaves out the byte that pads it: %s', (_name, wrap) => {
      for (const entries of [3, 255, 257]) {
        const bytes = new Uint8Array(entries + 1).map((_, i) =>
          i < entries ? (i % 250) + 1 : 0
        );

        const table = tableOf(entries, wrap(bytes));

        expect(table).toBeInstanceOf(Uint8Array);
        expect(Array.from(table)).toEqual(Array.from(bytes.slice(0, entries)));
      }
    });

    it('reads the bytes of a buffer without padding', () => {
      const bytes = new Uint8Array(257).map((_, i) => (i % 250) + 1);

      expect(tableOf(257, bytes.buffer)).toEqual(bytes);
    });

    it.each([
      ['an even number of entries and two more bytes', 4, 6],
      ['an odd number of entries and three more bytes', 5, 8],
      ['too few bytes', 5, 4],
    ])('is refused with %s', (_name, entries, length) => {
      expect(() => tableOf(entries, [new ArrayBuffer(length)])).toThrow(
        'length mismatch'
      );
    });
  });
});
