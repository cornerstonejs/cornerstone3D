import { describe, expect, it } from '@jest/globals';
import PointsManager from '../../src/utilities/PointsManager';

describe('PointsManager growth', () => {
  it.each([2, 3])('grows in points, not coordinates, in %iD', (dimensions) => {
    const points = new PointsManager({
      initialSize: 1,
      growSize: 4,
      dimensions,
    });
    const first = [1, 2, 3].slice(0, dimensions);
    const second = [4, 5, 6].slice(0, dimensions);
    points.push(first);
    points.push(second);

    expect(points.getTypedArray()).toHaveLength(5 * dimensions);
    expect(points.getPointArray(0)).toEqual(first);
    expect(points.getPointArray(1)).toEqual(second);
  });

  it('keeps growth geometric for large point sets', () => {
    const points = PointsManager.create3(1024);
    for (let i = 0; i <= 1024; i++) {
      points.push([i, i + 1, i + 2]);
    }
    expect(points.getTypedArray()).toHaveLength(2048 * 3);
    expect(points.getPointArray(-1)).toEqual([1024, 1025, 1026]);
  });

  it('stores the first point even when both sizes start at zero', () => {
    const points = new PointsManager({ initialSize: 0, growSize: 0 });
    points.push([1, 2, 3]);
    expect(points.getPointArray(0)).toEqual([1, 2, 3]);
  });
});
