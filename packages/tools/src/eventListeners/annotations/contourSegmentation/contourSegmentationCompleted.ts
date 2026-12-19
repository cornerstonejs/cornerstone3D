import viewportForContourEvent from '../../../utilities/contourSegmentation/viewportForContourEvent';
import { eventTarget, triggerEvent } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation } from '../../../types/ContourSegmentationAnnotation';
import type {
  AnnotationCompletedEventType,
  ContourAnnotationCompletedEventDetail,
} from '../../../types/EventTypes';
import isContourSegmentationAnnotation from '../../../utilities/contourSegmentation/isContourSegmentationAnnotation';
import {
  addContourStroke,
  removeContourStroke,
} from '../../../utilities/contourSegmentation/applyContourStroke';
import { Events } from '../../../enums';
/**
 * Event listener for ANNOTATION_COMPLETED on a contour-segmentation stroke.
 *
 * Polarity is read from `contourHoleProcessingEnabled` on the event detail:
 * the freehand tool sets it when the configured modifier (default Shift) is
 * held when the stroke starts. Per SEMANTICS.md:
 *   - shift held  → §3.1 REMOVE (always subtract from segment)
 *   - shift unheld → §3.2 ADD    (always union into segment)
 *
 * The polarity does NOT depend on stroke position, overlap with existing
 * contours, or whether the stroke encloses anything. Same-plane same-segment
 * polygons all participate in the boolean op per §5.0.
 */
export default async function contourSegmentationCompletedListener(
  evt: AnnotationCompletedEventType
): Promise<void> {
  const sourceAnnotation = evt.detail
    .annotation as ContourSegmentationAnnotation;

  if (!isContourSegmentationAnnotation(sourceAnnotation)) {
    return;
  }

  const viewport = viewportForContourEvent(evt.detail);
  if (!viewport) return;

  const { contourHoleProcessingEnabled = false } =
    evt.detail as ContourAnnotationCompletedEventDetail;

  if (contourHoleProcessingEnabled) {
    removeContourStroke(viewport, sourceAnnotation);
  } else {
    addContourStroke(viewport, sourceAnnotation);
  }

  triggerEvent(eventTarget, Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED, {
    element: viewport.element,
    sourceAnnotation,
  });
}
