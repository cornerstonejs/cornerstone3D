import { utilities, type Types } from '@cornerstonejs/core';
import type { SegmentTarget } from '../../../display/types';
import type { ContourSegmentationAnnotation as Contour } from '../../../types';
import { contours, editable, type ContourEditOptions } from './contourEdits';
import { replaceContours } from '../../../utilities/contourSegmentation/replaceContours';

/** Transform all boundaries before committing any. A new intersection or
 * escaped hole invalidates the entire edit in replaceContours. */
export function reshape(
  target: SegmentTarget,
  options: ContourEditOptions,
  transform: (annotation: Contour) => Types.Point3[]
) {
  if (!editable(target, options.viewport)) return false;
  const changes = contours(target, options.viewport).flatMap((annotation) => {
    const current = annotation.data.contour;
    let changed = false;
    function reshapeRing(polyline: Types.Point3[]) {
      const after = transform({
        ...annotation,
        data: { ...annotation.data, contour: { ...current, polyline } },
      });
      if (!after || after.length < 3 || utilities.deepEqual(after, polyline))
        return polyline;
      changed = true;
      return after;
    }
    const contour = { ...current, polyline: reshapeRing(current.polyline) };
    if (current.holes?.length)
      contour.holes = current.holes.map((hole) => ({
        ...hole,
        polyline: reshapeRing(hole.polyline),
      }));
    return changed ? [{ annotation, contour }] : [];
  });
  return !!replaceContours(target, [], [], options, changes);
}
