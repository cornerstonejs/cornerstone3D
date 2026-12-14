import { describe, it, expect } from '@jest/globals';
import { getValidatedNumericValue } from '../src/adapters/helpers';
import { utilities } from '@dcmjs-org/dcmjs';
import { RectangleROI } from '../src/adapters/Cornerstone3D/RectangleROI';
import CircleROI from '../src/adapters/Cornerstone3D/CircleROI';
import EllipticalROI from '../src/adapters/Cornerstone3D/EllipticalROI';

describe('getValidatedNumericValue', () => {
  it('keeps a finite number', () => {
    expect(getValidatedNumericValue(12.5)).toBe(12.5);
    expect(getValidatedNumericValue(0)).toBe(0);
    expect(getValidatedNumericValue(-3)).toBe(-3);
  });

  it('drops a number that is not finite', () => {
    expect(getValidatedNumericValue(NaN)).toBeUndefined();
    expect(getValidatedNumericValue(Infinity)).toBeUndefined();
    expect(getValidatedNumericValue(-Infinity)).toBeUndefined();
  });

  it('converts a numeric string, such as a DS value restored from an SR', () => {
    expect(getValidatedNumericValue('5')).toBe(5);
    expect(getValidatedNumericValue(' 12.5 ')).toBe(12.5);
    expect(getValidatedNumericValue('-3e2')).toBe(-300);
  });

  it('drops a string that is not a finite number', () => {
    expect(getValidatedNumericValue('')).toBeUndefined();
    expect(getValidatedNumericValue('  ')).toBeUndefined();
    expect(getValidatedNumericValue('abc')).toBeUndefined();
    expect(getValidatedNumericValue('NaN')).toBeUndefined();
    expect(getValidatedNumericValue('Infinity')).toBeUndefined();
  });

  it('drops an absent or non-numeric value', () => {
    expect(getValidatedNumericValue(undefined)).toBeUndefined();
    expect(getValidatedNumericValue(null)).toBeUndefined();
    expect(getValidatedNumericValue(true)).toBeUndefined();
    expect(getValidatedNumericValue({})).toBeUndefined();
  });

  it('keeps an [R, G, B] array whose entries are all finite', () => {
    expect(getValidatedNumericValue([10, 20, 30])).toEqual([10, 20, 30]);
  });

  it('keeps a typed array as a plain array', () => {
    const value = getValidatedNumericValue(new Float32Array([1, 2, 3]));
    expect(Array.isArray(value)).toBe(true);
    expect(value).toEqual([1, 2, 3]);
  });

  it('returns a copy, not the array it was given', () => {
    const rgb = [10, 20, 30];
    const value = getValidatedNumericValue(rgb);
    expect(value).toEqual(rgb);
    expect(value).not.toBe(rgb);
  });

  it('drops an array with any entry that is not a finite number', () => {
    expect(getValidatedNumericValue([10, NaN, 30])).toBeUndefined();
    expect(getValidatedNumericValue([10, Infinity, 30])).toBeUndefined();
    expect(getValidatedNumericValue([10, undefined, 30])).toBeUndefined();
    expect(getValidatedNumericValue([10, 'abc', 30])).toBeUndefined();
    expect(getValidatedNumericValue([10, '', 30])).toBeUndefined();
  });

  it('converts numeric string entries of an array', () => {
    expect(getValidatedNumericValue([10, '20', 30])).toEqual([10, 20, 30]);
    expect(getValidatedNumericValue(['1', '2', '3'])).toEqual([1, 2, 3]);
  });

  it('drops an empty array', () => {
    expect(getValidatedNumericValue([])).toBeUndefined();
  });
});

describe('RectangleROI.getTID300RepresentationArguments statistics', () => {
  const referencedImageId = 'imageId:1';

  function toolWithStats(stats) {
    return {
      metadata: { referencedImageId: '1' },
      data: {
        handles: {
          points: [
            [0, 0, 0],
            [10, 0, 0],
            [0, 10, 0],
            [10, 10, 0],
          ],
        },
        cachedStats: {
          [referencedImageId]: {
            areaUnit: 'mm²',
            modalityUnit: '',
            ...stats,
          },
        },
      },
    };
  }

  function getArguments(stats) {
    // A 3D measurement keeps the points as given, so no image conversion is needed.
    return RectangleROI.getTID300RepresentationArguments(
      toolWithStats(stats),
      true
    );
  }

  it('keeps [R, G, B] statistics of a color image', () => {
    const args = getArguments({
      area: 100,
      perimeter: 40,
      max: [255, 128, 64],
      mean: [100.5, 60.25, 30],
      stdDev: [5, 4, 3],
    });

    expect(args.area).toBe(100);
    expect(args.perimeter).toBe(40);
    expect(args.max).toEqual([255, 128, 64]);
    expect(args.mean).toEqual([100.5, 60.25, 30]);
    expect(args.stdDev).toEqual([5, 4, 3]);
  });

  it('leaves out statistics that are not finite', () => {
    const args = getArguments({
      area: Infinity,
      perimeter: NaN,
      max: [255, NaN, 64],
      mean: [],
      stdDev: 2,
    });

    expect(args.area).toBeUndefined();
    expect(args.perimeter).toBeUndefined();
    expect(args.max).toBeUndefined();
    expect(args.mean).toBeUndefined();
    expect(args.stdDev).toBe(2);
  });
});

describe('CircleROI.getTID300RepresentationArguments statistics', () => {
  function toolWithStats(cachedStats) {
    return {
      metadata: { referencedImageId: '1' },
      data: {
        handles: {
          points: [
            [0, 0, 0],
            [3, 4, 0],
          ],
        },
        cachedStats,
      },
    };
  }

  function getArguments(cachedStats) {
    // A 3D measurement keeps the points as given, so no image conversion is needed.
    return CircleROI.getTID300RepresentationArguments(
      toolWithStats(cachedStats),
      true
    );
  }

  it('keeps the cached radius when it is finite', () => {
    const args = getArguments({
      'imageId:1': { radius: 10, radiusUnit: 'px', area: Infinity },
    });

    expect(args.radius).toBe(10);
    expect(args.radiusUnit).toBe('px');
    expect(args.perimeter).toBeCloseTo(2 * Math.PI * 10);
    expect(args.area).toBeUndefined();
  });

  it('keeps a cached radius restored from an SR as a string', () => {
    const args = getArguments({
      'imageId:1': { radius: '10', radiusUnit: 'mm' },
    });

    expect(args.radius).toBe(10);
    expect(args.radiusUnit).toBe('mm');
    expect(args.perimeter).toBeCloseTo(2 * Math.PI * 10);
  });

  it('exports the SCOORD when no statistics were cached', () => {
    const args = getArguments({});

    expect(args.radius).toBe(5);
    expect(args.radiusUnit).toBe('mm');
    expect(args.perimeter).toBeCloseTo(2 * Math.PI * 5);
    expect(args.area).toBeUndefined();
    expect(args.mean).toBeUndefined();

    const contentItems = new utilities.TID300.Circle(args).contentItem();
    const numItems = contentItems.filter((item) => item.ValueType === 'NUM');
    const scoordItems = numItems.flatMap((item) =>
      [].concat(item.ContentSequence ?? [])
    );

    expect(numItems.length).toBeGreaterThan(0);
    expect(scoordItems.map((item) => item.ValueType)).toContain('SCOORD3D');
  });
});

describe('EllipticalROI.getTID300RepresentationArguments statistics', () => {
  function toolWithStats(cachedStats) {
    return {
      metadata: { referencedImageId: '1' },
      data: {
        handles: {
          // top, bottom, left, right: a 10 mm by 6 mm ellipse
          points: [
            [0, 5, 0],
            [0, -5, 0],
            [-3, 0, 0],
            [3, 0, 0],
          ],
        },
        cachedStats,
      },
    };
  }

  function getArguments(cachedStats) {
    // A 3D measurement keeps the points as given, so no image conversion is needed.
    return EllipticalROI.getTID300RepresentationArguments(
      toolWithStats(cachedStats),
      true
    );
  }

  it('keeps the cached area when it is finite', () => {
    const args = getArguments({
      'imageId:1': { area: 42, areaUnit: 'px²', mean: NaN },
    });

    expect(args.area).toBe(42);
    expect(args.areaUnit).toBe('px²');
    expect(args.mean).toBeUndefined();
  });

  it('exports the SCOORD when every statistic is null', () => {
    const args = getArguments({
      'imageId:1': {
        Modality: null,
        area: null,
        max: null,
        mean: null,
        stdDev: null,
        areaUnit: null,
      },
    });

    expect(args.area).toBeCloseTo(Math.PI * 5 * 3);
    expect(args.areaUnit).toBe('mm²');
    expect(args.max).toBeUndefined();
    expect(args.mean).toBeUndefined();
    expect(args.stdDev).toBeUndefined();

    const contentItems = new utilities.TID300.Ellipse(args).contentItem();
    const numItems = contentItems.filter((item) => item.ValueType === 'NUM');
    const scoordItems = numItems.flatMap((item) =>
      [].concat(item.ContentSequence ?? [])
    );

    expect(numItems).toHaveLength(1);
    expect(scoordItems.map((item) => item.ValueType)).toContain('SCOORD3D');
  });
});
