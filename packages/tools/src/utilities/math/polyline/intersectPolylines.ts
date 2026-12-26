import type { Types } from '@cornerstonejs/core';
import { BooleanOp } from '../../contourSegmentation/clipperBooleanOps';
import { booleanPolygons, outerRings } from './booleanRings';

/**
 * The regions that two closed polylines share.
 *
 * @param mainPolyCoords - The first polyline. Its last point connects to the
 *   first one.
 * @param clipPolyCoords - The second polyline
 * @returns One ring for each region, in the direction of the first polyline.
 *   There is none when the polylines only touch.
 */
export default function intersectPolylines(
  mainPolyCoords: Types.Point2[],
  clipPolyCoords: Types.Point2[]
): Types.Point2[][] {
  if (mainPolyCoords.length < 3 || clipPolyCoords.length < 3) {
    return [];
  }

  return outerRings(
    booleanPolygons(mainPolyCoords, clipPolyCoords, BooleanOp.Intersection),
    mainPolyCoords
  );
}
