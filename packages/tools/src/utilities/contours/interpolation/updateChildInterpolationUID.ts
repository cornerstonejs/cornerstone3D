import type { InterpolationROIAnnotation } from '../../../types/ToolSpecificAnnotationTypes';
import * as annotationState from '../../../stateManagement/annotation';

/**
 * Updates child annotation interpolation UIDs to be the parent interpolationUID
 * followed by `-{index}` where the index is the hole/child index.  This causes
 * child annotations to be matched positionally within the parent.
 */
export default function updateChildInterpolationUID(
  annotation: InterpolationROIAnnotation
) {
  const { parentAnnotationUID, annotationUID } = annotation;
  if (!parentAnnotationUID) {
    return annotation.interpolationUID;
  }
  const parentAnnotation = annotationState.state.getAnnotation(
    parentAnnotationUID
  ) as InterpolationROIAnnotation;
  if (!parentAnnotation?.interpolationUID) return;
  const { interpolationUID } = parentAnnotation;
  const index = parentAnnotation.childAnnotationUIDs.indexOf(annotationUID);
  if (index < 0) return;
  annotation.interpolationUID = `${interpolationUID}-${index}`;
  return annotation.interpolationUID;
}
