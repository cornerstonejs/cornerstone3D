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
 * https://github.com/cornerstonejs/cornerstone3D/issues/3258: the position of a
 * moved text box, through a whole report and its Part 10 file, twice.
 */
const at = (...points) => points.map(([column, row]) => world(column, row));
const polyline = at([10, 10], [30, 10], [34, 25], [12, 28]);
const closed = { contour: { polyline, closed: true } };

const TOOLS = [
  ['Length', { points: at([10, 10], [30, 12]) }],
  ['Bidirectional', { points: at([10, 10], [40, 10], [20, 5], [20, 15]) }],
  ['Angle', { points: at([10, 10], [30, 12], [18, 30]) }],
  ['CobbAngle', { points: at([10, 10], [30, 12], [18, 30], [40, 35]) }],
  ['RectangleROI', { points: at([10, 10], [30, 10], [10, 25], [30, 25]) }],
  ['CircleROI', { points: at([15, 15], [22, 15]) }],
  ['EllipticalROI', { points: at([15, 10], [15, 30], [10, 20], [20, 20]) }],
  ['PlanarFreehandROI', { points: [] }, closed],
  ['LivewireContour', { points: [polyline[0], polyline[2]] }, closed],
  [
    'SplineROI',
    { points: polyline },
    { ...closed, spline: { type: 'CATMULLROM' } },
  ],
];

const position = world(51.5, 62.25);

function expectPoints(points, expected) {
  expect(points).toHaveLength(expected.length);
  points.forEach((point, index) => {
    expect(point).toHaveLength(3);
    point.forEach((value, axis) =>
      expect(value).toBeCloseTo(expected[index][axis], 3)
    );
  });
}

describe.each([
  ['2D', false, 'SCOORD'],
  ['3D', true, 'SCOORD3D'],
])('text box of a measurement in a %s SR file', (_dimension, is3D, type) => {
  beforeAll(() => metaData.addProvider(provider, 10000));
  afterAll(() => metaData.removeProvider(provider));

  it.each(TOOLS)(
    'keeps its place for %s, also in a second export',
    (toolName, { points }, data = {}) => {
      let annotation = annotationOf(toolName, {
        ...data,
        label: 'lesion',
        handles: {
          points,
          textBox: { hasMoved: true, worldPosition: position },
        },
      });

      for (let round = 0; round < 2; round++) {
        const { items, annotations } = roundTrip(toolName, [annotation], is3D);
        const [text] = items.filter(
          (item) =>
            [item.ConceptNameCodeSequence].flat()[0]?.CodeValue ===
            'TextPosition'
        );
        expect(text.ValueType).toBe(type);

        expect(annotations).toHaveLength(1);
        [annotation] = annotations;
        const { textBox } = annotation.data.handles;
        expect(textBox.hasMoved).toBe(true);
        expectPoints([textBox.worldPosition], [position]);
        expectPoints(annotation.data.handles.points, points);
        if (data.contour) {
          expectPoints(annotation.data.contour.polyline, polyline);
        }
      }
    }
  );
});
