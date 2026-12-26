import { describe, it, expect } from '@jest/globals';
import getModalityLut from '../src/RenderingEngine/helpers/cpuFallback/rendering/getModalityLut';

describe('getModalityLut with a Modality LUT', () => {
  // LUT Descriptor [4, 10, 16]: four entries, the first maps stored value 10.
  const modalityLUT = { firstValueMapped: 10, lut: [100, 200, 300, 400] };

  it('maps the first mapped stored value to the first LUT entry', () => {
    const lut = getModalityLut(1, 0, modalityLUT);

    expect(lut(10)).toBe(100);
    expect(lut(11)).toBe(200);
    expect(lut(13)).toBe(400);
  });

  it('clamps values outside the mapped range to the end entries (guard)', () => {
    const lut = getModalityLut(1, 0, modalityLUT);

    expect(lut(0)).toBe(100);
    expect(lut(9)).toBe(100);
    expect(lut(14)).toBe(400);
    expect(lut(1000)).toBe(400);
  });

  it('reads a LUT whose first mapped value is 0 as before (guard)', () => {
    const lut = getModalityLut(1, 0, {
      firstValueMapped: 0,
      lut: [5, 6, 7],
    });

    expect([0, 1, 2].map(lut)).toEqual([5, 6, 7]);
  });

  it('uses slope and intercept without a Modality LUT (guard)', () => {
    expect(getModalityLut(2, -1024, undefined)(1000)).toBe(976);
  });
});
