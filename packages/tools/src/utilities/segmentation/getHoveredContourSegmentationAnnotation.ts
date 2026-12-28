import type { Types } from '@cornerstonejs/core';
import { getAnnotation } from '../../stateManagement';
import { getSegmentation } from '../../stateManagement/segmentation/segmentationState';
import { findContourBoundary } from '../contours/region';
import filterAnnotationsForDisplay from '../planar/filterAnnotationsForDisplay';

/** With a pointer, hit-test the boundaries visible in the originating pane.
 * The legacy one-argument query reports the shared highlighted annotation. */
export function getHoveredContourSegmentationAnnotation(
  segmentationId: string,
  pointer?: {
    viewport: Types.IViewport;
    worldPoint: Types.Point3;
    searchRadius: number;
  }
): number | undefined {
  const contours = getSegmentation(segmentationId)?.representationData.Contour;
  if (!contours?.annotationUIDsMap) return;
  const point = pointer?.viewport.worldToCanvas(pointer.worldPoint);
  for (const [segmentIndex, ids] of contours.annotationUIDsMap) {
    const annotations = Array.from(ids)
      .map((id) => getAnnotation(id))
      .filter(Boolean);
    if (!pointer) {
      if (annotations.some((annotation) => annotation.highlighted))
        return segmentIndex;
      continue;
    }
    const { viewport, searchRadius } = pointer;
    const rows = filterAnnotationsForDisplay(viewport, annotations);
    if (
      rows.some((row) =>
        findContourBoundary(row, viewport, point, searchRadius)
      )
    )
      return segmentIndex;
  }
}
