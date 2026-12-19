import { utilities } from '../../../../../core/src';
import { describe, it, expect } from '@jest/globals';
import selectHandles, {
  createDotValues,
  addInterval,
} from '../../../../src/utilities/contours/interpolation/selectHandles';

const { PointsManager } = utilities;

function createCircle(radius = 30) {
  const center = radius + 5;
  const points = PointsManager.create3(radius * 5);

  for (let angle = 0; angle < 360; angle++) {
    const radians = (angle * Math.PI) / 180;
    const dx = Math.cos(radians) * radius;
    const dy = Math.sin(radians) * radius;
    points.push([center + dx, center + dy, 0]);
  }
  return points;
}

function createSquare(edge) {
  const array = PointsManager.create3(410);
  for (let i = 0; i <= edge; i++) {
    array.push([i, 0, 0]);
  }
  for (let i = 1; i <= edge; i++) {
    array.push([edge, i, 0]);
  }
  for (let i = 1; i <= edge; i++) {
    array.push([edge - i, edge, 0]);
  }
  // This one is < edge to avoid the final point
  for (let i = 1; i < edge; i++) {
    array.push([0, edge - i, 0]);
  }
  return array;
}

describe('SelectHandles:', function () {
  it('subselects three distinct handles from five points', () => {
    const array = PointsManager.create3(5);
    for (let i = 0; i < 5; ++i) array.push([i, 0, 0]);
    const handles = selectHandles(array, { handleCount: 3 });
    expect(handles.length).toBe(3);
    expect(handles.map((point) => point[0])).toEqual([0, 1, 3]);
  });

  it('Should select corner handles for square', () => {
    const array = createSquare(9);
    const handles = selectHandles(array, { handleCount: 4 });
    expect(handles.getPointArray(3)).toEqual([0, 0, 0]);
    expect(handles.getPointArray(0)).toEqual([9, 0, 0]);
    expect(handles.getPointArray(1)).toEqual([9, 9, 0]);
    expect(handles.getPointArray(2)).toEqual([0, 9, 0]);
  });

  it('Should select corner and center handles for big square', () => {
    const array = createSquare(99);
    const handles = selectHandles(array, { handleCount: 8 });
    expect(handles.getPointArray(1)).toEqual([0, 0, 0]);
    expect(handles.getPointArray(3)).toEqual([99, 0, 0]);
    expect(handles.getPointArray(5)).toEqual([99, 99, 0]);
    expect(handles.getPointArray(7)).toEqual([0, 99, 0]);

    expect(handles.getPointArray(0)).toEqual([0, 49, 0]);
    expect(handles.getPointArray(2)).toEqual([50, 0, 0]);
    expect(handles.getPointArray(4)).toEqual([99, 50, 0]);
    expect(handles.getPointArray(6)).toEqual([49, 99, 0]);
  });

  it('keeps all corners and corresponding source handles when a corner crosses the start', () => {
    const ring = createSquare(99);
    for (const offset of [1, 49, 97, 100, 395]) {
      const shifted = ring.subselect(ring.length, offset);
      const source = PointsManager.create3(shifted.length);
      for (let i = 0; i < shifted.length; ++i) {
        const [x, y] = shifted.getPointArray(i);
        source.push([x, y, 10]);
      }
      shifted.sources = [source];
      const handles = selectHandles(shifted, { handleCount: 8 });
      const points = handles.map((point) => Array.from(point));
      expect(points).toHaveLength(8);
      expect(points).toEqual(
        expect.arrayContaining([
          [0, 0, 0],
          [99, 0, 0],
          [99, 99, 0],
          [0, 99, 0],
        ])
      );
      expect(handles.sources[0].map((point) => Array.from(point))).toEqual(
        points.map(([x, y]) => [x, y, 10])
      );
    }
  });

  it('caps the handle count at the number of points on a closed ring', () => {
    const ring = createSquare(4);
    const handles = selectHandles(ring, { handleCount: 20 });
    expect(handles.length).toBe(ring.length);
    for (let i = 0; i < ring.length; ++i) {
      expect(handles.getPointArray(i)).toEqual(ring.getPointArray(i));
    }
  });

  it('keeps an open end exactly once and preserves its source link', () => {
    const line = PointsManager.create3(6);
    for (let x = 0; x < 6; ++x) line.push([x, 0, 0]);
    line.sources = [line];
    for (const handleCount of [3, 12]) {
      const handles = selectHandles(line, {
        handleCount,
        isOpenUShapeContour: true,
      });
      const expected = handleCount === 3 ? [0, 2, 4, 5] : [0, 1, 2, 3, 4, 5];
      expect(handles.map((point) => point[0])).toEqual(expected);
      expect(handles.sources[0].map((point) => point[0])).toEqual(expected);
    }
  });

  describe('SelectHandles.Internals', () => {
    it('Assigns uniform dot value', () => {
      const array = createCircle(30);
      const dotValues = createDotValues(array);
      for (let i = 0; i < array.length; i++) {
        expect(dotValues[i]).toBeCloseTo(0.9945217967033386);
      }
    });

    it('addInterval should add the last point always', () => {
      const indices = [];
      const length = 1000;
      const interval = 99;
      expect(addInterval(indices, 0, 0, interval, length)).toBe(0);
      expect(indices.length).toBe(1);
      // Do it a second time, should still succeed and have the same length
      expect(addInterval(indices, 0, 0, interval, length)).toBe(0);
      expect(indices.length).toBe(1);

      // Now, for an odd length beyond 0
      expect(addInterval(indices, 0, interval - 10, interval, length)).toBe(
        interval - 10
      );
    });
  });
});
