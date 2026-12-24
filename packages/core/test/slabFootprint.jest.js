import { describe, expect, it } from '@jest/globals';
import {
  getConvexPolygon,
  getSlabFootprintPoints,
} from '../src/internal/slabFootprint';

const unit = (v) => v.map((x) => x / Math.hypot(...v));

describe('the footprint of a slab', () => {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((corner) =>
    [0, 1, 2].map((axis) => ((corner >> axis) & 1 ? 1 : -1))
  );

  it('is the cut of the plane for a slab without a thickness', () => {
    const normal = unit([1, 1, 0]);
    const polygon = getConvexPolygon(
      getSlabFootprintPoints(corners, [0.25, 0.25, 0], normal, 0),
      normal
    );

    expect(polygon).toHaveLength(4);
    polygon.forEach(([x, y, z]) => {
      expect(x + y).toBeCloseTo(0.5, 9);
      expect(Math.max(x, y)).toBeCloseTo(1, 9);
      expect(Math.abs(z)).toBeCloseTo(1, 9);
    });
  });

  it('is a polygon with an area when the plane holds two opposite edges', () => {
    const normal = unit([1, -1, 0]);

    for (const half of [0, 0.1, 5]) {
      const polygon = getConvexPolygon(
        getSlabFootprintPoints(corners, [0, 0, 0], normal, half),
        normal
      );

      expect(polygon).toHaveLength(4);
      polygon.forEach(([x, y]) => {
        expect(Math.abs(x + y) / Math.SQRT2).toBeCloseTo(Math.SQRT2, 9);
      });
    }
  });

  it('is the silhouette of the volume for its full depth along a diagonal', () => {
    const normal = unit([1, 1, 1]);
    const polygon = getConvexPolygon(
      getSlabFootprintPoints(corners, [0, 0, 0], normal, 10),
      normal
    );

    expect(polygon).toHaveLength(6);
    polygon.forEach((point) =>
      expect(Math.hypot(...point)).toBeCloseTo(Math.sqrt(8 / 3), 9)
    );
  });

  it('is empty for a slab beside the volume', () => {
    expect(getSlabFootprintPoints(corners, [5, 0, 0], [1, 0, 0], 3)).toEqual(
      []
    );
    expect(getConvexPolygon([], [1, 0, 0])).toEqual([]);
  });
});
