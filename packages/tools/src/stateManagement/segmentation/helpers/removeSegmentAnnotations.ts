import { getAnnotation } from '../../annotation/annotationState';
import {
  getAnnotationsUIDMapFromSegmentation,
  removeCompleteContourAnnotation,
} from '../utilities';
import { isContourSegmentationAnnotation } from '../../../utilities/contourSegmentation';
import type { ContourSegmentationAnnotation } from '../../../types';

/**
 * Clears/removes all contour segment annotations for a given segment index.
 * With recordHistory, record one step per family of contours.
 *
 * @param segmentationId - The unique identifier of the segmentation.
 * @param segmentIndex - The index of the segment to clear/remove the annotations from.
 * @param options - Optional. recordHistory: when true, record this removal in history.
 */
export function removeContourSegmentAnnotations(
  segmentationId: string,
  segmentIndex: number,
  options?: { recordHistory?: boolean }
) {
  const annotationUIDsMap =
    getAnnotationsUIDMapFromSegmentation(segmentationId);
  if (!annotationUIDsMap) {
    return;
  }

  const annotationUIDsSet = annotationUIDsMap.get(segmentIndex);
  if (!annotationUIDsSet) {
    return;
  }

  const annotationUIDs = Array.from(annotationUIDsSet);
  const annotations: ContourSegmentationAnnotation[] = [];

  for (const annotationUID of annotationUIDs) {
    const annotation = getAnnotation(annotationUID);
    if (isContourSegmentationAnnotation(annotation)) {
      annotations.push(annotation as ContourSegmentationAnnotation);
    }
  }

  if (annotations.length === 0) {
    return;
  }

  for (const annotation of annotations) {
    if (annotation.parentAnnotationUID) {
      continue; // Skip child annotations
    }
    removeCompleteContourAnnotation(annotation, options);
  }
}
