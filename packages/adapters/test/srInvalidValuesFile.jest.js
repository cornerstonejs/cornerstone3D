import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import '../src/adapters/Cornerstone3D';
import {
  annotationOf,
  first,
  provider,
  roundTrip,
  world,
} from './helpers/srRoundTrip';

/**
 * https://github.com/cornerstonejs/cornerstone3D/issues/2875, through a whole
 * report and its Part 10 file: a NumericValue is a DS, which cannot hold NaN
 * or an infinity.
 */
const at = (points) => points.map(([column, row]) => world(column, row));
const square = at([
  [10, 10],
  [30, 10],
  [30, 25],
  [10, 25],
]);

const ROIS = [
  [
    'RectangleROI',
    { handles: { points: [square[0], square[1], square[3], square[2]] } },
  ],
  [
    'EllipticalROI',
    {
      handles: {
        points: at([
          [15, 10],
          [15, 30],
          [10, 20],
          [20, 20],
        ]),
      },
    },
  ],
  [
    'CircleROI',
    {
      handles: {
        points: at([
          [15, 15],
          [22, 15],
        ]),
      },
    },
  ],
  [
    'PlanarFreehandROI',
    { contour: { polyline: square, closed: true }, handles: { points: [] } },
  ],
];

const LINES = [
  ['Length', { length: 10, unit: 'mm' }, 2],
  ['Bidirectional', { length: 10, width: 5, unit: 'mm' }, 4],
  ['Angle', { angle: 40 }, 3],
  ['CobbAngle', { angle: 40 }, 4],
];

const INVALID = [
  ['NaN', NaN],
  ['Infinity', Infinity],
  ['-Infinity', -Infinity],
];

const linePoints = (count) =>
  at([
    [10, 10],
    [40, 10],
    [20, 5],
    [20, 15],
  ]).slice(0, count);

const measuredValue = (num) => {
  const item = first(num.MeasuredValueSequence);
  return item && [item.NumericValue].flat().map(Number);
};

/** No NUM holds an invalid number, or a unit without a number. */
function expectValidNums(nums) {
  for (const num of nums) {
    const value = measuredValue(num);
    if (value) {
      expect(value.length).toBeGreaterThan(0);
      expect(value.every(Number.isFinite)).toBe(true);
    }
  }
}

function expectSamePoints(points, expected) {
  expect(points).toHaveLength(expected.length);
  points.forEach((point, index) =>
    point.forEach((value, axis) =>
      expect(Number(value)).toBeCloseTo(expected[index][axis], 3)
    )
  );
}

const pointsOf = (data) => data.contour?.polyline ?? data.handles.points;

describe.each([
  ['2D', false],
  ['3D', true],
])('%s SR file with an invalid statistic', (_dimension, is3D) => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  const write = (toolName, data, stats) => {
    const result = roundTrip(
      toolName,
      [annotationOf(toolName, data, stats)],
      is3D
    );
    expect(result.annotations).toHaveLength(1);
    const { cachedStats } = result.annotations[0].data;
    return { ...result, stats: Object.values(cachedStats)[0] };
  };

  describe.each(ROIS)('%s', (toolName, data) => {
    const units = {
      areaUnit: 'mm²',
      unit: 'mm',
      radiusUnit: 'mm',
      modalityUnit: 'HU',
    };

    it.each([...INVALID, ['one bad channel', [1, NaN, 3]]])(
      'leaves out %s and keeps the other values and the shape',
      (_name, invalid) => {
        const { nums, annotations, stats } = write(toolName, data, {
          ...units,
          area: 0,
          radius: 6,
          mean: invalid,
          max: -5,
          stdDev: 2,
        });

        expectValidNums(nums);
        expect(stats.mean).toBeUndefined();
        // Zero and negative values are values
        expect(Number(stats.area)).toBe(0);
        expect(Number(stats.max)).toBe(-5);
        expect(Number(stats.stdDev)).toBe(2);
        expectSamePoints(pointsOf(annotations[0].data), pointsOf(data));
      }
    );

    it('keeps the valid channels of a color image', () => {
      const { stats } = write(toolName, data, {
        ...units,
        area: 100,
        radius: 6,
        mean: [100.5, 60.25, 0],
        max: [255, Infinity, 64],
      });

      expect(stats.mean.map(Number)).toEqual([100.5, 60.25, 0]);
      expect(stats.max).toBeUndefined();
    });
  });

  it('writes no perimeter for a circle without a radius', () => {
    const [[, data]] = ROIS.filter(([name]) => name === 'CircleROI');
    const { nums, stats } = write('CircleROI', data, {
      area: 100,
      areaUnit: 'mm²',
      mean: 3,
      modalityUnit: 'HU',
    });

    expectValidNums(nums);
    expect(stats.perimeter).toBeUndefined();
    expect(stats.radius).toBeUndefined();
    expect(Number(stats.area)).toBe(100);
  });

  describe.each(LINES)('%s', (toolName, valid, count) => {
    const data = { handles: { points: linePoints(count) } };
    const keys = Object.keys(valid).filter((key) => key !== 'unit');

    it.each([...INVALID, ['null', null], ['no value', undefined]])(
      'writes an empty Measured Value Sequence for %s',
      (_name, invalid) => {
        const { nums, annotations, stats } = write(toolName, data, {
          unit: 'mm',
          ...Object.fromEntries(keys.map((key) => [key, invalid])),
        });

        expect(nums).toHaveLength(keys.length);
        for (const num of nums) {
          expect(measuredValue(num)).toBeUndefined();
        }
        for (const key of keys) {
          expect(stats?.[key]).toBeUndefined();
        }
        expectSamePoints(
          annotations[0].data.handles.points,
          data.handles.points
        );
      }
    );

    it('keeps a value', () => {
      const { nums, stats } = write(toolName, data, valid);

      expect(nums).toHaveLength(keys.length);
      for (const key of keys) {
        expect(Number(stats[key])).toBe(valid[key]);
      }
    });
  });
});
