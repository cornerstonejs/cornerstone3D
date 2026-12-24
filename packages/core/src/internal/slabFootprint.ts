import { vec3 } from 'gl-matrix';
import type { Point3 } from '../types';

/**
 * The footprint of a slab: the part of the view plane whose rays, along the
 * normal of the plane and within half the thickness on each side, cross the
 * volume. It is larger than the cut of the plane itself, because a ray beside
 * that cut can still enter the volume in front of the plane or behind it.
 */

/** The pairs of corners of a box, by corner number, that an edge joins. */
const BOX_EDGES = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((corner) =>
  [1, 2, 4]
    .filter((bit) => !(corner & bit))
    .map((bit) => [corner, corner | bit])
);

/**
 * The corners of the part of a volume that lies in a slab, each with its
 * position on the view plane: every ray of the footprint passes between them.
 * An edge of the volume that crosses a face of the slab gives the point of the
 * crossing.
 *
 * @param corners - The corners of the volume in world space, by corner number:
 *   bit 0 for the far side of the first axis, bit 1 for the second, bit 2 for
 *   the third
 * @param point - A point of the view plane
 * @param normal - The unit normal of the view plane
 * @param halfThickness - The reach of the slab on each side, in mm
 * @returns the points moved along the normal onto the view plane; none for a
 *   slab beside the volume
 */
export function getSlabFootprintPoints(
  corners: Point3[],
  point: Point3,
  normal: Point3,
  halfThickness: number
): Point3[] {
  const distances = corners.map(
    (corner) =>
      (corner[0] - point[0]) * normal[0] +
      (corner[1] - point[1]) * normal[1] +
      (corner[2] - point[2]) * normal[2]
  );
  const points: Point3[] = [];

  for (const [from, to] of BOX_EDGES) {
    const start = distances[from];
    const change = distances[to] - start;
    let first = 0;
    let last = 1;

    if (change !== 0) {
      const low = (-halfThickness - start) / change;
      const high = (halfThickness - start) / change;

      first = Math.max(first, Math.min(low, high));
      last = Math.min(last, Math.max(low, high));
    } else if (Math.abs(start) > halfThickness) {
      continue;
    }

    if (first > last) {
      continue;
    }

    for (const part of [first, last]) {
      const distance = start + part * change;

      points.push(
        corners[from].map(
          (value, axis) =>
            value + part * (corners[to][axis] - value) - distance * normal[axis]
        ) as Point3
      );
    }
  }

  return points;
}

/**
 * The convex polygon around points of a plane, for a polygon that covers a
 * footprint. The points come back in order around it, without the points
 * inside it or on its sides; none for points without an area.
 *
 * @param normal - The unit normal of the plane of the points
 */
export function getConvexPolygon(points: Point3[], normal: Point3): Point3[] {
  if (points.length < 3) {
    return [];
  }

  const [right, up] = getPlaneAxes(normal);
  const [origin] = points;
  const flat = points.map((point) => {
    const offset = vec3.subtract(
      [0, 0, 0] as unknown as vec3,
      point as unknown as vec3,
      origin as unknown as vec3
    );

    return { point, x: vec3.dot(offset, right), y: vec3.dot(offset, up) };
  });
  const size = Math.max(...flat.map(({ x, y }) => Math.hypot(x, y)));
  // Twice the area that a corner has to add. It drops the points that rounding
  // moves off a side, and a polygon with no width.
  const tolerance = 1e-9 * size * size;

  flat.sort((a, b) => a.x - b.x || a.y - b.y);

  const halfOf = (ordered: typeof flat) => {
    const chain: typeof flat = [];

    for (const next of ordered) {
      while (chain.length > 1) {
        const [a, b] = chain.slice(-2);

        if (
          (b.x - a.x) * (next.y - a.y) - (b.y - a.y) * (next.x - a.x) >
          tolerance
        ) {
          break;
        }

        chain.pop();
      }

      chain.push(next);
    }

    return chain.slice(0, -1);
  };

  const polygon = [...halfOf(flat), ...halfOf([...flat].reverse())];

  return polygon.length < 3 ? [] : polygon.map(({ point }) => point);
}

/** Two unit vectors at right angles to each other in a plane. */
function getPlaneAxes(normal: Point3): [vec3, vec3] {
  const smallest = normal
    .map(Math.abs)
    .reduce((least, size, axis, all) => (size < all[least] ? axis : least), 0);
  const across = [0, 0, 0];

  across[smallest] = 1;

  const right = vec3.cross(
    [0, 0, 0] as unknown as vec3,
    across as unknown as vec3,
    normal as unknown as vec3
  );

  vec3.normalize(right, right);

  return [
    right,
    vec3.cross([0, 0, 0] as unknown as vec3, normal as unknown as vec3, right),
  ];
}
