import type { Types } from '@cornerstonejs/core';

/**
 * Computes the handles of a start/end threshold ROI on each slice from the
 * start coordinate to the end coordinate, both included (one projection when
 * they are equal). The coordinates are values on the world axis
 * `projectionAxisIndex`, the axis closest to the view plane normal.
 *
 * The slices are `spacingInNormal` apart along the view plane normal. On a
 * tilted acquisition (gantry tilt, oblique MR) the normal is not parallel to
 * that axis, so one slice changes the axis coordinate by
 * `spacingInNormal * |normal[axis]|`. The step count therefore divides the
 * axis distance by `|normal[axis]|`, and each projection moves along the
 * normal, so it stays at the position that the user drew.
 *
 * The first projection moves every handle along the normal to the start
 * slice, so a handle that was dragged on another slice does not move the
 * range. The start slice is the plane perpendicular to the normal through the
 * first handle, moved along the normal to the start coordinate. When the
 * normal is parallel to the axis, this sets the axis coordinate of every
 * handle to the start coordinate.
 *
 * Saved annotations can hold coordinates that a float32 vector rounded, and
 * that rounding error grows with the coordinate magnitude. The step count
 * therefore adds a tolerance of a small fraction of the slice spacing plus
 * about four float32 ulps at the coordinate magnitude (`2 ** -21`). The
 * tolerance is capped at a quarter of the spacing, so it never adds a slice
 * beyond the end.
 *
 * @param points - The handles of the annotation.
 * @param projectionAxisIndex - The world axis (0, 1 or 2) closest to the view plane normal.
 * @param startCoordinate - The start value on that axis.
 * @param endCoordinate - The end value on that axis.
 * @param spacingInNormal - The slice spacing along the view plane normal.
 * @param viewPlaneNormal - The view plane normal. Without it, the normal is
 *   taken to be the world axis `projectionAxisIndex`.
 * @returns One array of handles for each slice, in double precision.
 */
export default function getStartEndProjectionPoints(
  points: Types.Point3[],
  projectionAxisIndex: number,
  startCoordinate: number,
  endCoordinate: number,
  spacingInNormal: number,
  viewPlaneNormal?: Types.Point3
): Types.Point3[][] {
  const normal = viewPlaneNormal
    ? viewPlaneNormal.map(Number)
    : [0, 0, 0].map((_, axis) => (axis === projectionAxisIndex ? 1 : 0));
  const normalOnAxis = normal[projectionAxisIndex];
  const absNormalOnAxis = Math.abs(normalOnAxis);

  const distance = Math.abs(endCoordinate - startCoordinate);
  const sign = endCoordinate < startCoordinate ? -1 : 1;
  // Moving one slice along the normal in this direction changes the axis
  // coordinate by `sign * spacingInNormal * |normal[axis]|`.
  const normalSign = normalOnAxis < 0 ? -sign : sign;
  const coordinateMagnitude = Math.max(
    Math.abs(startCoordinate),
    Math.abs(endCoordinate)
  );
  const tolerance = Math.min(
    spacingInNormal * 1e-3 + coordinateMagnitude * 2 ** -21,
    spacingInNormal / 4
  );
  const numberOfSteps = Math.floor(
    (distance / absNormalOnAxis + tolerance) / spacingInNormal
  );

  // Distance along the normal from the first handle to the start slice
  const firstPoint = points[0];
  const offsetToStart =
    (startCoordinate - firstPoint[projectionAxisIndex]) / normalOnAxis;
  // For each handle: its distance along the normal from the first handle
  const offsetsFromFirst = points.map(
    (point) =>
      (point[0] - firstPoint[0]) * normal[0] +
      (point[1] - firstPoint[1]) * normal[1] +
      (point[2] - firstPoint[2]) * normal[2]
  );

  const projections: Types.Point3[][] = [];
  for (let step = 0; step <= numberOfSteps; step++) {
    const stepDistance = step * spacingInNormal;
    projections.push(
      points.map((point, index) => {
        const offset = offsetsFromFirst[index];
        const move = offsetToStart - offset + normalSign * stepDistance;
        const projected = [
          point[0] + move * normal[0],
          point[1] + move * normal[1],
          point[2] + move * normal[2],
        ] as Types.Point3;
        // The axis coordinate is computed from the start coordinate, so that
        // it is exact when the normal is parallel to the axis.
        projected[projectionAxisIndex] =
          startCoordinate +
          (point[projectionAxisIndex] -
            firstPoint[projectionAxisIndex] -
            offset * normalOnAxis) +
          sign * stepDistance * absNormalOnAxis;
        return projected;
      })
    );
  }
  return projections;
}
