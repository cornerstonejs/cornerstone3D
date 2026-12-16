import type { Annotation } from '../../types';
import { contourPlane } from '../contourSegmentation/contourPlanes';
import { combineCoplanarContours } from '../../stateManagement/segmentation/helpers/combineCoplanarContours';

/** Build regions on each original patient plane. Mesh and RT XOR rings
 * have parity semantics. Independent stored regions are additive. */
export function createContourRegions(
  records: Annotation[],
  operation: 'xor' | 'union' = 'xor'
): Annotation[] {
  const planes = new Map<string, Annotation[]>();
  for (const item of records) {
    const plane = contourPlane(item);
    if (
      !plane ||
      item.data.contour.polyline.some(
        (p) => !(plane.distanceToPlane(p) <= 0.001)
      )
    )
      throw new Error('Expected coplanar contour points');
    const key = JSON.stringify([plane.key, item.metadata.referencedImageId]);
    if (!planes.has(key)) planes.set(key, []);
    planes.get(key).push(item);
  }
  const result: Annotation[] = [];
  for (const group of planes.values()) {
    result.push(...combineCoplanarContours(group, operation));
  }
  return result;
}
