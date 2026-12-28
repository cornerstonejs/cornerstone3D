import { describe, expect, it } from '@jest/globals';
import { getSlabPolygon } from '../src/internal/slabFootprint';
import {
  boxCorners,
  createRandom,
  cross,
  dot,
  randomDirection,
  randomNormal,
  randomSlab,
  unit,
} from './utils/randomSlabs';

const minus = (a, b) => a.map((x, i) => x - b[i]);

/** The area of a polygon in a plane, from its corners in order. */
function areaOf(polygon, normal) {
  let area = 0;

  for (let i = 1; i + 1 < polygon.length; i++) {
    area += dot(
      cross(minus(polygon[i], polygon[0]), minus(polygon[i + 1], polygon[0])),
      normal
    );
  }

  return area / 2;
}

/** The part of an edge of the volume that lies in the slab. */
function clipEdge(from, to, point, normal, half) {
  const [a, b] = [from, to].map((p) => dot(minus(p, point), normal));
  const at = (level) => (level - a) / (b - a);
  const [first, last] =
    a === b
      ? [Math.abs(a) <= half ? 0 : 2, 1]
      : [
          Math.max(0, Math.min(at(-half), at(half))),
          Math.min(1, Math.max(at(-half), at(half))),
        ];

  return first > last
    ? []
    : [first, last].map((t) => from.map((x, i) => x + t * (to[i] - x)));
}

/**
 * The area of the shadow of the part of a volume in a slab, computed another
 * way: from the corners of that part. The shadow is as wide on a line across
 * it as the widest pair of segments between two corners. That width changes
 * evenly between the lines through the corners, so the strips between those
 * add up to the area. No corner is left out, and none compared with another.
 */
function areaOfShadow(corners, point, normal, half) {
  const right = unit(cross(normal, unit([0.3123, 0.7345, 0.6021])));
  const up = cross(normal, right);
  const flat = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((corner) =>
    [1, 2, 4]
      .filter((bit) => !(corner & bit))
      .flatMap((bit) =>
        clipEdge(corners[corner], corners[corner | bit], point, normal, half)
      )
      .map((p) => {
        const offset = minus(p, corners[0]);

        return [dot(offset, right), dot(offset, up)];
      })
  );
  const widthAt = (y) => {
    let low = Infinity;
    let high = -Infinity;

    for (const [x0, y0] of flat) {
      if (y0 <= y) {
        for (const [x1, y1] of flat) {
          if (y1 >= y) {
            const x = y1 > y0 ? x0 + ((y - y0) / (y1 - y0)) * (x1 - x0) : x0;

            low = Math.min(low, x);
            high = Math.max(high, x);
          }
        }
      }
    }

    return high - low;
  };
  const levels = flat.map(([, y]) => y).sort((one, other) => one - other);
  const widths = levels.map(widthAt);

  return levels
    .slice(1)
    .reduce(
      (sum, y, i) => sum + ((widths[i] + widths[i + 1]) / 2) * (y - levels[i]),
      0
    );
}

/** The area of the shadow of a whole volume: half that of its faces. */
function areaOfWholeShadow(corners, normal) {
  const edges = [1, 2, 4].map((corner) => minus(corners[corner], corners[0]));

  return [0, 1, 2].reduce(
    (sum, a) =>
      sum + Math.abs(dot(cross(edges[a], edges[(a + 1) % 3]), normal)),
    0
  );
}

function randomCase(random) {
  const scale = 10 ** (-1 + random() * 4.3);
  const direction = randomDirection(random);
  const size = [0, 1, 2].map(() => scale * (0.02 + 0.98 * random()));
  const centre = [0, 1, 2].map(() => 2000 * (random() - 0.5));
  const corners = boxCorners(size, direction, centre);
  const normal = randomNormal(random, direction);

  return { corners, normal, ...randomSlab(random, corners, normal), scale };
}

describe('the polygon of a slab', () => {
  const corners = boxCorners([2, 2, 2], [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]);

  it('is the cut of the plane for a slab without a thickness', () => {
    const normal = unit([1, 1, 0]);
    const polygon = getSlabPolygon(corners, [0.25, 0.25, 0], normal, 0);

    expect(areaOf(polygon, normal)).toBeCloseTo(1.5 * Math.SQRT2 * 2, 9);
    polygon.forEach(([x, y, z]) => {
      expect(x + y).toBeCloseTo(0.5, 9);
      expect(Math.max(x, y, Math.abs(z))).toBeLessThan(1 + 1e-9);
    });
  });

  it('has an area when the plane holds two opposite edges', () => {
    for (const normal of [
      unit([1, -1, 0]),
      unit([1, 1, 0]),
      unit([0, 1, -1]),
    ]) {
      for (const half of [0, 0.1, 5]) {
        expect(
          areaOf(getSlabPolygon(corners, [0, 0, 0], normal, half), normal)
        ).toBeCloseTo(4 * Math.SQRT2, 9);
      }
    }
  });

  it('is the shadow of the volume for its full depth', () => {
    const normal = unit([1, 1, 1]);

    expect(
      areaOf(getSlabPolygon(corners, [0, 0, 0], normal, 10), normal)
    ).toBeCloseTo(4 * Math.sqrt(3), 9);
  });

  it('keeps the corner of a side that is straight only to rounding', () => {
    const volume = boxCorners(
      [500, 500, 300],
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
      [-12.3, 41.7, -880.5]
    );
    const normal = [
      -0.6383402907518086, -0.7594061495207218, -0.12579337531447143,
    ];
    const point = [-54.787170873955446, 76.67876080713134, -862.6642611333896];
    const polygon = getSlabPolygon(volume, point, normal, 1000);

    expect(
      areaOf(polygon, normal) / areaOfWholeShadow(volume, normal)
    ).toBeCloseTo(1, 9);
  });

  it('is empty for a slab beside the volume', () => {
    expect(getSlabPolygon(corners, [5, 0, 0], [1, 0, 0], 3)).toEqual([]);
  });

  // SLAB_CASES=100000 runs more of them.
  const count = Number(process.env.SLAB_CASES ?? 3000);

  it(`has the area of the shadow of the volume in the slab, for ${count} random slabs`, () => {
    const random = createRandom(20261224);
    let wrong = 0;
    let largest = 0;
    let withArea = 0;
    let first;

    for (let each = 0; each < count; each++) {
      const { corners: box, normal, point, half, scale } = randomCase(random);
      const whole = areaOfWholeShadow(box, normal);
      const polygon = getSlabPolygon(box, point, normal, half);
      const area = polygon.length ? areaOf(polygon, normal) : 0;
      // Rounding decides on a face that lies just at the end of the slab, so
      // the shadow is that of a slab a little thinner, a little thicker, or
      // anything between.
      const reach = 1e-9 * (scale + Math.hypot(...point));
      const least = areaOfShadow(box, point, normal, Math.max(0, half - reach));
      const most = areaOfShadow(box, point, normal, half + reach);
      const error = Math.max(least - area, area - most) / whole;

      withArea += least > 1e-6 * whole ? 1 : 0;
      largest = Math.max(largest, error);

      // Two ways to the whole shadow, so the reference is checked as well.
      if (box.every((c) => Math.abs(dot(minus(c, point), normal)) < half)) {
        expect(Math.abs(most / whole - 1)).toBeLessThan(1e-6);
      }

      if (error > 1e-6) {
        wrong++;
        first ??= { each, normal, point, half, box, area, least, most };
      }
    }

    if (process.env.SLAB_CASES) {
      console.log(JSON.stringify({ count, withArea, wrong, largest }));
    }

    expect({ wrong, first }).toEqual({ wrong: 0, first: undefined });
    expect(withArea).toBeGreaterThan(0.7 * count);
  });
});
