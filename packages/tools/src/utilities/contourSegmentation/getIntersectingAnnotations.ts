import type { Types } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation } from '../../types/ContourSegmentationAnnotation';
import {
  convertContourPolylineToCanvasSpace,
  checkIntersection,
} from './sharedOperations';
import { scopeContext, atContourSource } from '../../display/scope';

/**
 * Finds all existing contour segmentation annotations that intersect with the
 * `sourcePolyline` or ones that `sourcePolyline` is inside of (potential holes).
 * The comparison is done in canvas space.
 *
 * @param viewport - The viewport context for coordinate conversions.
 * @param sourcePolyline - The polyline of the newly completed contour in canvas space.
 * @param contourSegmentationAnnotations - An array of existing contour segmentations to check against.
 * @returns An array of objects containing the `targetAnnotation`, its `targetPolyline` in canvas space,
 *          and a boolean `isContourHole` indicating if the source polyline is inside the target.
 */
function findAllIntersectingContours(
  viewport: Types.IViewport,
  sourcePolyline: Types.Point2[],
  contourSegmentationAnnotations: ContourSegmentationAnnotation[]
): Array<{
  targetAnnotation: ContourSegmentationAnnotation;
  targetPolyline: Types.Point2[];
  isContourHole: boolean;
}> {
  const intersectingContours: Array<{
    targetAnnotation: ContourSegmentationAnnotation;
    targetPolyline: Types.Point2[];
    isContourHole: boolean;
  }> = [];

  const context = scopeContext(viewport);

  for (let i = 0; i < contourSegmentationAnnotations.length; i++) {
    const targetAnnotation = contourSegmentationAnnotations[i];
    if (!atContourSource(context, targetAnnotation)) continue;
    const targetPolyline = convertContourPolylineToCanvasSpace(
      targetAnnotation.data.contour.polyline,
      viewport
    );

    const { isContourHole, hasIntersection } = checkIntersection(
      sourcePolyline,
      targetPolyline
    );
    if (hasIntersection) {
      intersectingContours.push({
        targetAnnotation,
        targetPolyline,
        isContourHole,
      });
    }
  }

  return intersectingContours;
}

export { findAllIntersectingContours };
