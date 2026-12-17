import { mat3 } from 'gl-matrix';
import type { Mat3, Point3 } from '../types';

type Axes = { direction: ArrayLike<number>; spacing: Point3 };
const inverses = new WeakMap<Axes, { forward: Mat3; inverse: Mat3 }>();

// Spacing and direction can change in place. The translation is applied
// separately, so a change of origin alone can reuse the linear transform.
function unchanged(forward: Mat3, d: ArrayLike<number>, s: Point3) {
  for (let axis = 0; axis < 3; axis++) {
    const i = axis * 3;
    if (
      forward[i] !== d[i] * s[axis] ||
      forward[i + 1] !== d[i + 1] * s[axis] ||
      forward[i + 2] !== d[i + 2] * s[axis]
    )
      return false;
  }
  return true;
}

/** Map world displacements to continuous indices. The third column joins
 * slice origins and may be oblique to the first two. Keep double precision
 * for large origins and exact half-voxel positions. */
export function getWorldToIndexTransform(grid: Axes): Mat3 | undefined {
  const cached = inverses.get(grid);
  const { direction: d, spacing: s } = grid;
  if (cached && unchanged(cached.forward, d, s)) return cached.inverse;
  const forward: Mat3 = [
    d[0] * s[0],
    d[1] * s[0],
    d[2] * s[0],
    d[3] * s[1],
    d[4] * s[1],
    d[5] * s[1],
    d[6] * s[2],
    d[7] * s[2],
    d[8] * s[2],
  ];
  const inverse = forward.slice() as Mat3;
  if (!mat3.invert(inverse, forward) || !inverse.every(Number.isFinite)) return;
  inverses.set(grid, { forward, inverse });
  return inverse;
}
