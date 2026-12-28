import type { Types } from '@cornerstonejs/core';
import { BooleanOp } from '../../contourSegmentation/clipperBooleanOps';
import { unifyWeaklyConnectedPolygons } from '../../contourSegmentation/bridgeWeaklyConnected';
import { booleanPolygons, outerRings } from './booleanRings';

/**
 * Merge two planar polylines (2D) into one outline.
 *
 * One ring cannot hold everything. Polylines that only touch at a corner become
 * one ring that passes the corner twice. When they lie apart, the result is the
 * target alone. A hole between them is left out. Use
 * `utilities.contourSegmentation.unifyPolylineSets` to get every piece and hole.
 *
 * @param targetPolyline - The first polyline. Its last point connects to the
 *   first one.
 * @param sourcePolyline - The second polyline
 * @returns The outer ring, in the direction of the target
 */
function mergePolylines(
  targetPolyline: Types.Point2[],
  sourcePolyline: Types.Point2[]
): Types.Point2[] {
  const merged = unifyWeaklyConnectedPolygons(
    booleanPolygons(targetPolyline, sourcePolyline, BooleanOp.Union)
  );

  return merged.length === 1
    ? outerRings(merged, targetPolyline)[0]
    : targetPolyline.slice();
}

export { mergePolylines };
