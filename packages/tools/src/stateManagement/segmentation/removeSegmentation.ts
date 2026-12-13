import { defaultSegmentationStateManager } from './SegmentationStateManager';
import {
  getAllAnnotations,
  removeAnnotation,
} from '../annotation/annotationState';
import { utilities } from '@cornerstonejs/core';
import { detach, guard, segmentationEntry } from '../../display/targets';

/**
 * Removes the segmentation from the segmentation state manager and its representations from all viewports
 *
 * @triggers SEGMENTATION_REMOVED
 *
 * @param segmentationId - The id of the segmentation
 */
export function removeSegmentation(segmentationId: string): boolean {
  const segmentationStateManager = defaultSegmentationStateManager;

  const entry = segmentationEntry(segmentationId);
  if (entry && !guard(entry, true)) return false;
  if (!segmentationStateManager.getSegmentation(segmentationId)) return false;
  for (const record of getAllAnnotations()) {
    const linked = record.data?.segmentation as { segmentationId?: string };
    if (
      linked?.segmentationId === segmentationId ||
      record.metadata?.segmentationId === segmentationId
    ) {
      removeAnnotation(record.annotationUID);
    }
  }
  segmentationStateManager.removeSegmentation(segmentationId);
  return true;
}

/**
 * Removes all segmentations from the segmentation state manager and their representations from all viewports
 *
 * @triggers SEGMENTATION_REMOVED for each segmentation
 */
export function removeAllSegmentations(): void {
  const segmentationStateManager = defaultSegmentationStateManager;
  const segmentations = segmentationStateManager.getState().segmentations;

  utilities.HistoryMemo.DefaultHistoryMemo.clear();
  for (const { segmentationId } of segmentations)
    detach(segmentationEntry(segmentationId));

  // Remove each segmentation
  const segmentationIds = segmentations.map(
    (segmentation) => segmentation.segmentationId
  );
  segmentationIds.forEach((segmentationId) => {
    removeSegmentation(segmentationId);
  });

  // Clear the state
  segmentationStateManager.resetState();
}
