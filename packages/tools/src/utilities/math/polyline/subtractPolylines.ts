import type { Types } from '@cornerstonejs/core';
import { BooleanOp } from '../../contourSegmentation/clipperBooleanOps';
import { booleanPolygons, outerRings } from './booleanRings';

/**
 * What is left of a closed polyline without the region of another one.
 *
 * A ring cannot hold a hole. When the source lies inside the target, the
 * result is the outline of the target. Use
 * `utilities.contourSegmentation.subtractPolylineSets` to get the holes too.
 *
 * @param targetPolylineCoords - The polyline to cut. Its last point connects to
 *   the first one.
 * @param sourcePolylineCoords - The polyline to take away
 * @returns The outer ring of each piece, in the direction of the target
 */
export default function subtractPolylines(
  targetPolylineCoords: Types.Point2[],
  sourcePolylineCoords: Types.Point2[]
): Types.Point2[][] {
  if (targetPolylineCoords.length < 3) {
    return [];
  }
  if (sourcePolylineCoords.length < 3) {
    return [targetPolylineCoords.slice()];
  }

  return outerRings(
    booleanPolygons(
      targetPolylineCoords,
      sourcePolylineCoords,
      BooleanOp.Difference
    ),
    targetPolylineCoords
  );
}
