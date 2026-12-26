import type { Types } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation as Contour } from '../../types';
import { createPolylineHole, mergeIntersections } from './sharedOperations';

/** A contained stroke becomes a hole in its first enclosing ring.
 * Intersections with multiple outer rings are committed together. */
export function processMultipleIntersections(
  viewport: Types.IViewport,
  sourceAnnotation: Contour,
  sourcePolyline: Types.Point2[],
  intersectingContours: Array<{
    targetAnnotation: Contour;
    targetPolyline: Types.Point2[];
    isContourHole: boolean;
  }>
): void {
  const enclosing = intersectingContours.find((item) => item.isContourHole);
  if (enclosing) {
    createPolylineHole(viewport, enclosing.targetAnnotation, sourceAnnotation);
    return;
  }
  mergeIntersections(
    viewport,
    sourceAnnotation,
    sourcePolyline,
    intersectingContours
  );
}
