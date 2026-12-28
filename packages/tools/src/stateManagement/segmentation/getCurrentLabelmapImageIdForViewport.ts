import type { Types } from '@cornerstonejs/core';
import { defaultSegmentationStateManager } from './SegmentationStateManager';
import { getSegmentation } from './getSegmentation';
import { getLabelmapImageIdsForReferencedImageId } from './labelmapModel/labelmapImageIdMapping';
import { getLabelmapForSegment } from './helpers/labelmapSegmentationState';

/** The image for the active segment. No image is returned on
 * an uncovered frame of a sparse layer. For rendering all layers use
 * getCurrentLabelmapImageIdsForViewport. */
export function getCurrentLabelmapImageIdForViewport(
  viewportId: string | Types.IViewport,
  segmentationId: string
): string | undefined {
  return defaultSegmentationStateManager.getCurrentLabelmapImageIdForViewport(
    viewportId,
    segmentationId
  );
}

/**
 * Retrieves the labelmap image IDs for a specific viewport and segmentation representation.
 * If the segmentation has multiple imageIds for in the current view of the same segmentation
 * this function will return an array of imageIds.
 *
 * @param viewportId - The ID of the viewport.
 * @param segmentationId -  The ID of the segmentation.
 * @returns An array of labelmap image IDs.
 */
export function getCurrentLabelmapImageIdsForViewport(
  viewportId: string | Types.IViewport,
  segmentationId: string
) {
  const segmentationStateManager = defaultSegmentationStateManager;
  return segmentationStateManager.getCurrentLabelmapImageIdsForViewport(
    viewportId,
    segmentationId
  );
}

/** Restrict the search to one segment's backing layer when layers overlap. */
export function getLabelmapImageIdsForImageId(
  imageId: string,
  segmentationId: string,
  segmentIndex?: number
) {
  if (segmentIndex !== undefined) {
    const mask = getSegmentation(segmentationId);
    const layer = mask && getLabelmapForSegment(mask, segmentIndex);
    return layer ? getLabelmapImageIdsForReferencedImageId(layer, imageId) : [];
  }
  const segmentationStateManager = defaultSegmentationStateManager;
  return segmentationStateManager.getLabelmapImageIdsForImageId(
    imageId,
    segmentationId
  );
}
