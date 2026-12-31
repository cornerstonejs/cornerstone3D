import type { Types } from '@cornerstonejs/core';
import type { ContourSegmentationAnnotation } from '../../../types';
import { getAnnotation } from '../../annotation/annotationState';
import { getSegmentation } from '../getSegmentation';
import { getPolylinesMap } from './getPolylineMap';
import findIslands from '../../../utilities/contours/findIslands';
import getNormal3 from '../../../utilities/math/polyline/getNormal3';
import { removeCompleteContourAnnotation } from './removeCompleteContourAnnotation';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'stateManagement.segmentation.utilities.removeContourIslands'
);

/**
 * Converts a planar world polyline to 2D coordinates in its own plane. Distances
 * stay in mm, so areas do not depend on the viewport zoom, pan or rotation.
 */
function convertPolylineToPlaneSpace(polyline: Types.Point3[]): Types.Point2[] {
  const normal = getNormal3(polyline);
  // Any in-plane axes will do, so pick a direction not parallel to the normal
  const { u, v } = cornerstoneUtilities.voxelSlab.createPlaneBasis(
    normal,
    Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  );

  return polyline.map((point) => [vec3.dot(point, u), vec3.dot(point, v)]);
}

/**
 * Removes contour islands from a segmentation segment by detecting and deleting small isolated contours.
 * Islands are contours that are smaller than the specified threshold and are not connected to larger contours.
 * This helps clean up segmentations by removing noise and small artifacts.
 *
 * @param segmentationId - The unique identifier of the segmentation
 * @param segmentIndex - The index of the segment within the segmentation
 * @param options - Configuration options for island detection
 * @param options.threshold - The minimum area threshold for contours in cm2 (default: 3)
 */
export default function removeContourIslands(
  segmentationId: string,
  segmentIndex: number,
  options: { threshold: number } = { threshold: 3 }
) {
  const segmentation = getSegmentation(segmentationId);
  if (!segmentation) {
    cs3dLogger.warn(`Invalid segmentation given ${segmentationId}`);
    return;
  }
  if (!segmentation.representationData.Contour) {
    cs3dLogger.warn(
      `No contour representation found for segmentation ${segmentationId}`
    );
    return;
  }

  const { annotationUIDsMap } = segmentation.representationData.Contour;
  const polylinesMap =
    annotationUIDsMap?.get(segmentIndex) &&
    getPolylinesMap(segmentation.representationData.Contour, segmentIndex);
  if (!polylinesMap) {
    cs3dLogger.warn(
      `Error extracting contour data from segment ${segmentIndex} in segmentation ${segmentationId}`
    );
    return;
  }

  // Skip open contours here: a straight one can look closed after the projection
  const keys = Array.from(polylinesMap.keys()).filter(
    (key) =>
      (getAnnotation(key) as ContourSegmentationAnnotation).data.contour.closed
  );
  const polylines = keys.map((key) =>
    convertPolylineToPlaneSpace(polylinesMap.get(key))
  );

  const islands = findIslands(polylines, options.threshold);
  if (islands?.length > 0) {
    islands.forEach((index) => {
      const annotation = getAnnotation(
        keys[index]
      ) as ContourSegmentationAnnotation;
      removeCompleteContourAnnotation(annotation);
    });
  }
}
