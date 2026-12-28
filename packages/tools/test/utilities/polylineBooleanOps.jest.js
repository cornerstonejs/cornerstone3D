/**
 * Unit tests for the polygon boolean-op "workhorses" used by contour
 * segmentation (region-growing merges, hole punching, freehand ROI
 * editing): `intersectPolylines`, `subtractPolylines`, and `mergePolylines`
 * (aka the polyline union, exported from `combinePolyline.ts`).
 *
 * We assert semantic properties (result area via `getArea`, point-in-polygon
 * spot checks, closedness) rather than exact vertex order/count, since the
 * boolean-op algorithms are free to introduce extra vertices at intersection
 * points.
 */
import { describe, it, expect } from '@jest/globals';

import getArea from '../../src/utilities/math/polyline/getArea';
import getSignedArea from '../../src/utilities/math/polyline/getSignedArea';
import containsPoint from '../../src/utilities/math/polyline/containsPoint';
import isClosed from '../../src/utilities/math/polyline/isClosed';
import intersectPolylines from '../../src/utilities/math/polyline/intersectPolylines';
import subtractPolylines from '../../src/utilities/math/polyline/subtractPolylines';
import { mergePolylines } from '../../src/utilities/math/polyline/combinePolyline';

// Two 10-wide-by-10/12-tall rectangles overlapping in a 5x10 region:
//   A: x in [0, 10],  y in [0, 10]   (area 100)
//   B: x in [5, 15],  y in [-1, 11]  (area 120)
//   overlap: x in [5, 10], y in [0, 10] (area 50)
//
// B is taller than A, so that no corner of the overlap is a corner of both. The
// cases with shared corners and edges are at the end of this file.
const A = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];
const B = [
  [5, -1],
  [15, -1],
  [15, 11],
  [5, 11],
];

function totalArea(polygons) {
  return polygons.reduce((sum, poly) => sum + getArea(poly), 0);
}

describe('intersectPolylines', () => {
  it('computes the overlap region of two overlapping rectangles (area 50)', () => {
    const result = intersectPolylines(A, B);
    expect(result).toHaveLength(1);
    expect(isClosed([...result[0], result[0][0]])).toBe(true);
    // Overlap is x in [5,10], y in [0,10] -> area 5*10 = 50.
    expect(totalArea(result)).toBeCloseTo(50, 6);
    // Spot checks: (7,5) is in the overlap; (2,5) is only in A; (12,5) is
    // only in B.
    expect(containsPoint(result[0], [7, 5])).toBe(true);
    expect(containsPoint(result[0], [2, 5])).toBe(false);
    expect(containsPoint(result[0], [12, 5])).toBe(false);
  });

  it('returns an empty array for two disjoint polygons', () => {
    const far = [
      [100, 100],
      [110, 100],
      [110, 110],
      [100, 110],
    ];
    expect(intersectPolylines(A, far)).toEqual([]);
  });

  it('returns the fully-contained polygon when one polygon is entirely inside the other', () => {
    const inner = [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ];
    const result = intersectPolylines(A, inner);
    expect(result).toHaveLength(1);
    // Inner is fully inside A, so the intersection equals inner: area
    // (7-3)*(7-3) = 16.
    expect(totalArea(result)).toBeCloseTo(16, 6);
  });

  it('returns an empty array for degenerate (fewer than 3 point) input', () => {
    expect(
      intersectPolylines(A, [
        [0, 0],
        [1, 1],
      ])
    ).toEqual([]);
  });
});

describe('subtractPolylines', () => {
  it('computes target-minus-source for two overlapping rectangles (area 50)', () => {
    const result = subtractPolylines(A, B);
    expect(result).toHaveLength(1);
    expect(isClosed([...result[0], result[0][0]])).toBe(true);
    // A (area 100) minus the 50-area overlap leaves the x in [0,5] strip of
    // A, area 5*10 = 50.
    expect(totalArea(result)).toBeCloseTo(50, 6);
    // Spot checks: (2,5) is in the remaining strip; (7,5) was subtracted
    // away (it's in the overlap); (12,5) was never part of A.
    expect(containsPoint(result[0], [2, 5])).toBe(true);
    expect(containsPoint(result[0], [7, 5])).toBe(false);
    expect(containsPoint(result[0], [12, 5])).toBe(false);
  });

  it('returns the target unchanged when subtracting a disjoint polygon', () => {
    const far = [
      [100, 100],
      [110, 100],
      [110, 110],
      [100, 110],
    ];
    const result = subtractPolylines(A, far);
    expect(result).toHaveLength(1);
    expect(totalArea(result)).toBeCloseTo(100, 6);
  });

  it('returns an empty set when subtracting an identical polygon', () => {
    expect(subtractPolylines(A, A.slice())).toEqual([]);
  });

  it('returns the target polyline as-is when the source has fewer than 3 points', () => {
    const result = subtractPolylines(A, [
      [0, 0],
      [1, 1],
    ]);
    expect(result).toEqual([A]);
  });

  it('returns the outline of the target when the subtracted polygon lies inside it', () => {
    // A ring cannot hold a hole. `subtractPolylineSets` returns it.
    const inner = [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ];
    const result = subtractPolylines(A, inner);
    expect(result).toHaveLength(1);
    expect(totalArea(result)).toBeCloseTo(100, 6);
  });
});

describe('mergePolylines (union)', () => {
  it('computes the union of two overlapping rectangles', () => {
    const result = mergePolylines(A, B);
    expect(isClosed([...result, result[0]])).toBe(true);
    // Union area = area(A) + area(B) - area(overlap) = 100 + 120 - 50 = 170.
    expect(getArea(result)).toBeCloseTo(170, 6);
    // Spot checks: a point unique to A, a point unique to B, and a point
    // in neither should all resolve correctly against the merged outline.
    expect(containsPoint(result, [2, 5])).toBe(true); // only in A
    expect(containsPoint(result, [12, 5])).toBe(true); // only in B
    expect(containsPoint(result, [50, 50])).toBe(false); // in neither
  });

  it('returns the larger polygon unchanged when one polygon fully contains the other', () => {
    const inner = [
      [3, 3],
      [7, 3],
      [7, 7],
      [3, 7],
    ];
    const result = mergePolylines(A, inner);
    expect(getArea(result)).toBeCloseTo(100, 6);
  });

  it('returns the target when the polygons lie apart', () => {
    // One ring cannot hold two pieces. `unifyPolylineSets` returns both.
    const far = [
      [100, 100],
      [110, 100],
      [110, 110],
      [100, 110],
    ];
    const result = mergePolylines(A, far);
    expect(result).toEqual(A);
  });
});

describe('polygons that share corners and edges', () => {
  const box = (left, top, right, bottom) => [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
  // Name, source, and the area and number of rings of each operation on A.
  // Merge always returns one ring.
  it.each([
    ['the same height', box(5, 0, 15, 10), [50, 1], [50, 1], 150],
    ['one corner', box(5, 0, 15, 12), [50, 1], [50, 1], 170],
    ['every corner', box(0, 0, 10, 10), [100, 1], [0, 0], 100],
    ['a full edge', box(10, 0, 20, 10), [0, 0], [100, 1], 200],
    ['a part of an edge', box(10, 3, 20, 7), [0, 0], [100, 1], 140],
    ['a longer edge', box(10, -5, 20, 15), [0, 0], [100, 1], 300],
    ['a point of contact', box(10, 10, 20, 20), [0, 0], [100, 1], 200],
    ['a corner, from the inside', box(0, 0, 4, 4), [16, 1], [84, 1], 100],
    ['an edge, from the inside', box(3, 0, 7, 4), [16, 1], [84, 1], 100],
    ['two edges, across', box(3, 0, 7, 10), [40, 1], [60, 2], 100],
    ['two edges, from outside', box(-5, 0, 15, 10), [100, 1], [0, 0], 200],
  ])(
    'have the right area with %s in common',
    (_name, source, [shared, sharedRings], [rest, restRings], merged) => {
      // Any first point and any direction of either polygon
      for (const target of [A, A.slice().reverse()])
        for (const turned of [source, source.slice().reverse()])
          for (let start = 0; start < 4; start++) {
            const other = [...turned.slice(start), ...turned.slice(0, start)];
            const both = intersectPolylines(target, other);
            const left = subtractPolylines(target, other);
            const all = mergePolylines(target, other);
            expect(both).toHaveLength(sharedRings);
            expect(totalArea(both)).toBeCloseTo(shared, 6);
            expect(left).toHaveLength(restRings);
            expect(totalArea(left)).toBeCloseTo(rest, 6);
            expect(getArea(all)).toBeCloseTo(merged, 6);
            expect(all.length).toBeLessThan(12);
            for (const ring of [...both, ...left, all])
              expect(Math.sign(getSignedArea(ring))).toBe(
                Math.sign(getSignedArea(target))
              );
          }
    }
  );

  it('do not change the polygons that go in', () => {
    const target = Object.freeze(A.map((point) => Object.freeze([...point])));
    const source = Object.freeze(B.map((point) => Object.freeze([...point])));
    for (const operation of [
      intersectPolylines,
      subtractPolylines,
      mergePolylines,
    ])
      expect(() => operation(target, source)).not.toThrow();
  });

  it('split the target in a shared part and the rest', () => {
    const random = (seed) => () =>
      (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const star = (next) => {
      const center = [40 + next() * 20, 40 + next() * 20];
      const count = 5 + Math.floor(next() * 12);
      return Array.from({ length: count }, (_, i) => {
        const angle = ((i + next() * 0.6) / count) * 2 * Math.PI;
        const radius = 8 + next() * 22;
        return [
          center[0] + radius * Math.cos(angle),
          center[1] + radius * Math.sin(angle),
        ];
      });
    };
    const wrong = [];
    for (let seed = 0; seed < 300; seed++) {
      const next = random(seed * 11 + 1);
      const [target, source] = [star(next), star(next)];
      // The rest would have a hole
      if (source.every((point) => containsPoint(target, point))) continue;
      const parts = [
        ...intersectPolylines(target, source),
        ...subtractPolylines(target, source),
      ];
      if (Math.abs(totalArea(parts) - getArea(target)) > 1e-3) wrong.push(seed);
    }
    expect(wrong).toEqual([]);
  });
});
