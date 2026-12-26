import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { metaData } from '@cornerstonejs/core';
import '../src/adapters/Cornerstone3D';
import {
  annotationOf,
  provider,
  roundTrip,
  world,
} from './helpers/srRoundTrip';

/**
 * https://github.com/cornerstonejs/cornerstone3D/issues/3255, through a whole
 * report and its Part 10 file: an ROI keeps its shape when it has no values.
 */
const outline = [
  world(10, 10),
  world(40, 10),
  world(40, 30),
  world(25, 38),
  world(10, 30),
];
const hole = [world(15, 15), world(15, 25), world(25, 25), world(25, 15)];
const spline = [10, 14, 18, 22, 26, 30, 34, 38].map((column, index) =>
  world(column, index % 2 ? 24 : 12)
);

const SHAPES = [
  [
    'a rectangle',
    'RectangleROI',
    {
      handles: {
        points: [
          [10, 10],
          [20, 10],
          [10, 25],
          [20, 25],
        ].map(at),
      },
    },
  ],
  [
    'an ellipse',
    'EllipticalROI',
    {
      handles: {
        points: [
          [15, 10],
          [15, 30],
          [10, 20],
          [20, 20],
        ].map(at),
      },
    },
  ],
  [
    'a circle',
    'CircleROI',
    {
      handles: {
        points: [
          [15, 15],
          [22, 15],
        ].map(at),
      },
    },
  ],
  [
    'a closed contour',
    'PlanarFreehandROI',
    { contour: { polyline: outline, closed: true }, handles: { points: [] } },
  ],
  [
    'an open contour',
    'PlanarFreehandROI',
    {
      contour: { polyline: outline.slice(0, 4), closed: false },
      handles: { points: [outline[0], outline[3]] },
    },
  ],
  [
    'a spline',
    'SplineROI',
    {
      contour: { polyline: spline, closed: true },
      handles: { points: spline.filter((_, index) => index % 2 === 0) },
      spline: { type: 'CATMULLROM' },
    },
  ],
  [
    'a livewire contour',
    'LivewireContour',
    {
      contour: { polyline: outline, closed: true },
      handles: { points: [outline[0], outline[2]] },
    },
  ],
  [
    'a contour with a hole',
    'PlanarFreehandROI',
    {
      contour: {
        polyline: outline,
        closed: true,
        holes: [{ holeId: 'hole', polyline: hole }],
      },
      handles: { points: [] },
    },
  ],
];

function at([column, row]) {
  return world(column, row);
}

const allOf = (value) => ({
  area: value,
  perimeter: value,
  length: value,
  radius: value,
  mean: value,
  max: value,
  stdDev: value,
  unit: 'mm',
  areaUnit: 'mm²',
  radiusUnit: 'mm',
  modalityUnit: 'HU',
});

const STATS = [
  ['no values', undefined],
  // What JSON makes of NaN
  ['null values', allOf(null)],
  ['NaN values', allOf(NaN)],
];

const VALUES = ['area', 'perimeter', 'length', 'radius', 'mean', 'max'];

function expectPoints(points, expected) {
  expect(points).toHaveLength(expected.length);
  points.forEach((point, index) =>
    point.forEach((value, axis) =>
      expect(Number(value)).toBeCloseTo(expected[index][axis], 3)
    )
  );
}

describe.each([
  ['2D', false],
  ['3D', true],
])('%s SR file of an ROI without values', (_dimension, is3D) => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  describe.each(STATS)('%s', (_stats, stats) => {
    it.each(SHAPES)('restores %s', (_name, toolName, data) => {
      const { nums, annotations } = roundTrip(
        toolName,
        [annotationOf(toolName, data, stats)],
        is3D
      );

      // No value was measured, so the file holds none
      expect(nums).toEqual([]);

      expect(annotations).toHaveLength(1);
      const [{ data: restored }] = annotations;
      expectPoints(restored.handles.points, data.handles.points);
      if (data.contour) {
        expectPoints(restored.contour.polyline, data.contour.polyline);
        expect(restored.contour.closed).toBe(data.contour.closed);
        const holes = restored.contour.holes ?? [];
        expect(holes).toHaveLength(data.contour.holes?.length ?? 0);
        holes.forEach((ring, index) =>
          expectPoints(ring.polyline, data.contour.holes[index].polyline)
        );
      }
      expect(restored.spline).toEqual(data.spline);

      // and the reader makes up none
      for (const restoredStats of Object.values(restored.cachedStats)) {
        for (const key of VALUES) {
          expect(restoredStats[key]).toBeUndefined();
        }
      }
    });
  });
});
