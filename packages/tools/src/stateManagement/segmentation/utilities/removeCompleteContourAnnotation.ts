import type { ContourSegmentationAnnotation } from '../../../types';
import { getAnnotation } from '../../annotation/annotationState';
import { matchAnnotation, scopeContext } from '../../../display/scope';
import { editable, type ContourEditOptions } from './contourEdits';
import { removeContours } from '../../../utilities/contourSegmentation/replaceContours';

/** Remove a stored contour with its holes, or a single hole and its parent link. */
export function removeCompleteContourAnnotation(
  annotation: ContourSegmentationAnnotation,
  options: ContourEditOptions = {}
) {
  const target = annotation?.data?.segmentation;
  if (
    !target ||
    getAnnotation(annotation.annotationUID) !== annotation ||
    !editable(target, options.viewport)
  )
    return false;
  if (
    options.viewport &&
    !matchAnnotation(scopeContext(options.viewport), annotation).allowed
  )
    return false;
  return removeContours(target, [annotation], options);
}
