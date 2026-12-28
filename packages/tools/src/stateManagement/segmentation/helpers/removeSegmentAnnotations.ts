import { getAnnotation } from '../../annotation/annotationState';
import { getAnnotationsUIDMapFromSegmentation } from '../utilities';
import { isContourSegmentationAnnotation } from '../../../utilities/contourSegmentation';
import { removeContours } from '../../../utilities/contourSegmentation/replaceContours';
import type { ContourSegmentationAnnotation } from '../../../types';

/**
 * Removes all contours of a segment as one step in history. A protected
 * contour stops the whole removal.
 *
 * @param segmentationId - The unique identifier of the segmentation.
 * @param segmentIndex - The index of the segment to clear/remove the annotations from.
 */
export function removeContourSegmentAnnotations(
  segmentationId: string,
  segmentIndex: number
) {
  const uids =
    getAnnotationsUIDMapFromSegmentation(segmentationId)?.get(segmentIndex);
  const contours = Array.from(uids ?? [], getAnnotation).filter((annotation) =>
    isContourSegmentationAnnotation(annotation)
  );
  removeContours(
    { segmentationId, segmentIndex },
    contours as ContourSegmentationAnnotation[],
    {}
  );
}
