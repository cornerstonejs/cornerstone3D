import type { Annotation } from '../../../types/AnnotationTypes';
import type { ContourAnnotationCompletedEventDetail } from '../../../types/EventTypes';
import { consumeRoiCut } from '../liveContour';
import { emitCompleted } from './state';

/**
 * Triggers an annotation completed event for contours (same annotation completed
 * event but with more specific details).
 */
export function triggerContourAnnotationCompleted(
  annotation: Annotation,
  contourHoleProcessingEnabled = false
): void {
  completeContour({ annotation, contourHoleProcessingEnabled });
}

export function completeContour(detail: ContourAnnotationCompletedEventDetail) {
  const { annotation, contourHoleProcessingEnabled } = detail;
  if (
    contourHoleProcessingEnabled &&
    annotation.data.contour?.closed &&
    !annotation.data.segmentation &&
    consumeRoiCut(annotation)
  )
    return;
  emitCompleted(detail);
}
