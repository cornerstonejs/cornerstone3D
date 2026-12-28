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
 * https://github.com/cornerstonejs/cornerstone3D/issues/3270: the minimum of an
 * ROI, through a whole report and its Part 10 file.
 */
const at = (...points) => points.map(([column, row]) => world(column, row));
const square = at([10, 10], [20, 10], [20, 20], [10, 20]);
const closed = {
  contour: { polyline: square, closed: true },
  handles: { points: square },
};

const ROIS = [
  [
    'RectangleROI',
    { handles: { points: at([10, 10], [20, 10], [10, 20], [20, 20]) } },
  ],
  ['PlanarFreehandROI', { ...closed, handles: { points: [] } }],
  ['LivewireContour', closed],
  ['SplineROI', { ...closed, spline: { type: 'LINEAR' } }],
  // These two always wrote it
  ['CircleROI', { handles: { points: at([15, 15], [20, 15]) } }],
  [
    'EllipticalROI',
    { handles: { points: at([15, 10], [15, 20], [10, 15], [20, 15]) } },
  ],
];

const stats = {
  area: 49,
  areaUnit: 'mm²',
  perimeter: 28,
  radius: 3.5,
  radiusUnit: 'mm',
  unit: 'mm',
  mean: 40,
  stdDev: 2,
  max: 50,
  modalityUnit: 'HU',
};

const meaningsOf = (nums) =>
  nums.map((num) => [num.ConceptNameCodeSequence].flat()[0].CodeMeaning);

describe.each([
  ['2D', false],
  ['3D', true],
])('minimum of an ROI in a %s SR file', (_dimension, is3D) => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  function restore(toolName, data, roiStats) {
    const { nums, annotations } = roundTrip(
      toolName,
      [annotationOf(toolName, data, roiStats)],
      is3D
    );
    const [restored] = Object.values(annotations[0].data.cachedStats);
    return { meanings: meaningsOf(nums), restored };
  }

  describe.each(ROIS)('%s', (toolName, data) => {
    it.each([
      ['a negative one, as for air or fat', -30],
      ['0', 0],
      ['one per color channel', [12, 0, 7]],
    ])('restores %s', (_name, min) => {
      const { meanings, restored } = restore(toolName, data, { ...stats, min });

      expect(meanings).toContain('Minimum');
      expect([restored.min].flat().map(Number)).toEqual([min].flat());
      expect(Number(restored.max)).toBe(50);
    });

    it.each([
      ['none', undefined],
      ['an invalid one', NaN],
    ])('writes no Minimum item for %s', (_name, min) => {
      const { meanings, restored } = restore(toolName, data, { ...stats, min });

      expect(meanings).not.toContain('Minimum');
      expect(restored.min).toBeUndefined();
    });
  });

  it('writes no Minimum item for an open contour', () => {
    const { meanings, restored } = restore(
      'PlanarFreehandROI',
      {
        contour: { polyline: square.slice(0, 3), closed: false },
        handles: { points: [square[0], square[2]] },
      },
      { length: 14, unit: 'mm' }
    );

    expect(meanings).toEqual(['Perimeter']);
    expect(Number(restored.length)).toBe(14);
    expect(restored.min).toBeUndefined();
  });
});
