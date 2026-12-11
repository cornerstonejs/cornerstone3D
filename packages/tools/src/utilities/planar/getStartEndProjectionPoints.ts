import type { Types } from '@cornerstonejs/core';

/**
 * Computes the handles of a start/end threshold ROI on each slice from the
 * start coordinate to the end coordinate, both included (one projection when
 * they are equal). The first projection puts every handle on the start
 * coordinate, so a handle that was dragged on another slice does not move the
 * range. The coordinates are values on the world axis `projectionAxisIndex`.
 *
 * Saved annotations can hold coordinates that a float32 vector rounded, and
 * that rounding error grows with the coordinate magnitude. The step count
 * therefore adds a tolerance of a small fraction of the slice spacing plus
 * about four float32 ulps at the coordinate magnitude (`2 ** -21`). The
 * tolerance is capped at a quarter of the spacing, so it never adds a slice
 * beyond the end.
 *
 * Limit: the projection steps along the world axis, not along the view plane
 * normal. For a tilted acquisition (gantry tilt, oblique MR), the start and end
 * coordinates are `spacing * |normal[axis]|` apart for each slice, so the last
 * slice can be lost and each projection moves in the image plane. See
 * https://github.com/cornerstonejs/cornerstone3D/issues/3247.
 *
 * @param points - The handles of the annotation.
 * @param projectionAxisIndex - The world axis (0, 1 or 2) closest to the view plane normal.
 * @param startCoordinate - The start value on that axis.
 * @param endCoordinate - The end value on that axis.
 * @param spacingInNormal - The slice spacing along the view plane normal.
 * @returns One array of handles for each slice, in double precision.
 */
export default function getStartEndProjectionPoints(
  points: Types.Point3[],
  projectionAxisIndex: number,
  startCoordinate: number,
  endCoordinate: number,
  spacingInNormal: number
): Types.Point3[][] {
  const distance = Math.abs(endCoordinate - startCoordinate);
  const sign = endCoordinate < startCoordinate ? -1 : 1;
  const coordinateMagnitude = Math.max(
    Math.abs(startCoordinate),
    Math.abs(endCoordinate)
  );
  const tolerance = Math.min(
    spacingInNormal * 1e-3 + coordinateMagnitude * 2 ** -21,
    spacingInNormal / 4
  );
  const numberOfSteps = Math.floor((distance + tolerance) / spacingInNormal);

  const projections: Types.Point3[][] = [];
  for (let step = 0; step <= numberOfSteps; step++) {
    const coordinate = startCoordinate + sign * step * spacingInNormal;
    projections.push(
      points.map((point) => {
        const projected = [point[0], point[1], point[2]] as Types.Point3;
        projected[projectionAxisIndex] = coordinate;
        return projected;
      })
    );
  }
  return projections;
}
