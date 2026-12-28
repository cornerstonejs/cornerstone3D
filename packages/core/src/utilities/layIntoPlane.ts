import { vec3 } from 'gl-matrix';
import type { Point2, Point3 } from '../types';

/** The directions of the rows and the columns of a flat slice, and its pixels. */
export type FlatSlice = {
  xDirection: Point3;
  yDirection: Point3;
  /** Along a row and along a column, in mm. */
  spacing: Point2;
};

/** Below this no pixel of an image of any size leaves the plane. */
const IN_PLANE = 1e-12;

/** A vector in double precision. Layers lie 0.0001 mm apart, and 32 bits round
 * the far side of a large image by a part of that. */
const createVector = () => [0, 0, 0] as unknown as vec3;

/**
 * @internal A slice as a view along `viewPlaneNormal` shows it: its rows and
 * columns laid into the plane of the view.
 *
 * A planar view is a parallel projection, so the depth of a pixel is not in the
 * picture. It only decides which layer is in front. A slice that is turned a
 * little against the view, by its acquisition or by the rounding of its
 * orientation, would lie partly behind the layer below, and that part would not
 * show. Each draw path therefore lays the slice into the plane first. All of the
 * slice then has one depth, which can be measured at any of its points.
 *
 * Each pixel keeps its place on the screen: the directions get the length that
 * the projection gives them, as a smaller spacing.
 */
export function layIntoPlane(
  slice: FlatSlice,
  viewPlaneNormal: Point3
): FlatSlice & { zDirection: Point3 } {
  const normal = vec3.normalize(createVector(), viewPlaneNormal);
  const [x, y] = [slice.xDirection, slice.yDirection].map((direction) =>
    projectDirection(direction, normal)
  );
  const across = vec3.cross(createVector(), x.direction, y.direction);

  return {
    xDirection: x.direction,
    yDirection: y.direction,
    zDirection: toPoint3(
      vec3.dot(across, normal) < 0 ? vec3.negate(across, normal) : normal
    ),
    spacing: [slice.spacing[0] * x.length, slice.spacing[1] * y.length],
  };
}

function projectDirection(
  direction: Point3,
  normal: vec3
): { direction: Point3; length: number } {
  const depth = vec3.dot(direction, normal);

  if (Math.abs(depth) < IN_PLANE) {
    return { direction: toPoint3(direction), length: 1 };
  }

  const laid = vec3.scaleAndAdd(createVector(), direction, normal, -depth);
  const length = vec3.length(laid);

  return { direction: toPoint3(vec3.scale(laid, laid, 1 / length)), length };
}

function toPoint3(vector: ArrayLike<number>): Point3 {
  // No negative zeros.
  return [vector[0] + 0, vector[1] + 0, vector[2] + 0];
}
