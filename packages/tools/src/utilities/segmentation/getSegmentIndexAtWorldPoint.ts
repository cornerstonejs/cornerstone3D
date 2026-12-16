import type { Types } from '@cornerstonejs/core';
import { SegmentationRepresentations } from '../../enums';
import { getSegmentation } from '../../stateManagement/segmentation/segmentationState';
import type {
  Annotation,
  ContourSegmentationAnnotation,
  Segmentation,
} from '../../types';
import { getAnnotation } from '../../stateManagement';
import { isPointInsidePolyline3D } from '../math/polyline';
import filterAnnotationsForDisplay from '../planar/filterAnnotationsForDisplay';
import {
  labelAt,
  resolveLabelmapGrid,
} from '../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import {
  getLabelmaps,
  getSegmentIndexForLabelValue,
} from '../../stateManagement/segmentation/helpers/labelmapSegmentationState';

type Options = {
  representationType?: SegmentationRepresentations;
  viewport?: Types.IViewport;
};

/**
 * Get the segment at the specified world point in the viewport.
 * @param segmentationId - The ID of the segmentation to get the segment for.
 * @param worldPoint - The world point to get the segment for.
 *
 * @returns The index of the segment at the world point, or undefined if not found.
 */
export function getSegmentIndexAtWorldPoint(
  segmentationId: string,
  worldPoint: Types.Point3,
  options = {} as Options
): number {
  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) return;
  const representationData = segmentation.representationData;

  // if representationType is not provided, we will use the first representation
  const desiredRepresentation =
    options?.representationType ?? Object.keys(representationData)[0];

  if (!desiredRepresentation) {
    throw new Error(
      `Segmentation ${segmentationId} does not have any representations`
    );
  }

  switch (desiredRepresentation) {
    case SegmentationRepresentations.Labelmap:
      return getSegmentIndexAtWorldForLabelmap(
        segmentation,
        worldPoint,
        options
      );
    case SegmentationRepresentations.Contour:
      return getSegmentIndexAtWorldForContour(
        segmentation,
        worldPoint,
        options
      );
    default:
      return;
  }
}

/**
 * Retrieves the segment index at a given world point for a labelmap.
 *
 * @param labelmapData - The labelmap segmentation data.
 * @param worldPoint - The world point to retrieve the segment at.
 *
 * @returns The segment index at the given world point, or undefined if not found.
 */
export function getSegmentIndexAtWorldForLabelmap(
  segmentation: Segmentation,
  worldPoint: Types.Point3,
  { viewport }: Options
): number | undefined {
  for (const layer of getLabelmaps(segmentation)) {
    const grid = resolveLabelmapGrid(segmentation, layer, viewport);
    const value = grid && labelAt(grid, worldPoint);
    if (value)
      return getSegmentIndexForLabelValue(
        segmentation,
        layer.labelmapId,
        value
      );
  }
}

/**
 * Retrieves the segment index at a given world point for contour segmentation.
 *
 * @param segmentation - The segmentation data.
 * @param worldPoint - The world point to check.
 * @param options - The options for segmentation.
 * @returns The segment index at the given world point, or undefined if not found.
 */
export function getSegmentIndexAtWorldForContour(
  segmentation: Segmentation,
  worldPoint: Types.Point3,
  { viewport }: Options
): number {
  const contourData = segmentation.representationData.Contour;

  // Map every contour annotation back to its segment index so we can restrict
  // the search to the annotations the viewport is actually displaying.
  const segmentIndexByAnnotation = new Map<Annotation, number>();
  for (const [segmentIndex, annotationUIDs] of contourData.annotationUIDsMap) {
    for (const annotationUID of annotationUIDs) {
      const annotation = getAnnotation(
        annotationUID
      ) as ContourSegmentationAnnotation;

      if (annotation) {
        segmentIndexByAnnotation.set(annotation, Number(segmentIndex));
      }
    }
  }

  // Only consider contours displayed on the current slice. Reusing the same
  // filter the renderer applies (filterAnnotationsWithinSlice for volume
  // viewports, isReferenceViewable for stack viewports) ensures a contour from
  // another slice is not matched - its polyline shares the view plane normal and
  // the point-in-polyline test projects to 2D, so it would otherwise contain the
  // point even though it belongs to a different slice.
  const displayableAnnotations = filterAnnotationsForDisplay(
    viewport,
    Array.from(segmentIndexByAnnotation.keys())
  );

  for (const annotation of displayableAnnotations) {
    const { polyline } = (annotation as ContourSegmentationAnnotation).data
      .contour;

    // This function checks whether we are inside the contour. It does not
    // check if we are exactly on the contour, which is highly unlikely given
    // the canvas pixel resolution of 1 decimal place we have by design.
    if (isPointInsidePolyline3D(worldPoint, polyline)) {
      return segmentIndexByAnnotation.get(annotation);
    }
  }
}
