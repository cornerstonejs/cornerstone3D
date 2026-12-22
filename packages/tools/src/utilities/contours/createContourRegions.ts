import type { Annotation } from '../../types';
import {
  contourPlane,
  groupBySlice,
  PLANE_TOLERANCE_MM,
} from '../contourSegmentation/contourPlanes';
import { combineCoplanarContours } from '../../stateManagement/segmentation/helpers/combineCoplanarContours';

/** Build regions on each original patient plane. Mesh and RT XOR rings
 * have parity semantics. Independent stored regions are additive. */
export function createContourRegions(
  records: Annotation[],
  operation: 'xor' | 'union' = 'xor'
): Annotation[] {
  for (const item of records) {
    const plane = contourPlane(item);
    if (
      !plane ||
      item.data.contour.polyline.some(
        (p) => !(plane.distanceToPlane(p) <= PLANE_TOLERANCE_MM)
      )
    )
      throw new Error('Expected coplanar contour points');
  }
  return groupBySlice(records, (item) => item).flatMap((group) =>
    combineCoplanarContours(group, operation)
  );
}
