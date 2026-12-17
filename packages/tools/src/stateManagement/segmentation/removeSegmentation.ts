import { defaultSegmentationStateManager } from './SegmentationStateManager';
import {
  getAllAnnotations,
  removeAnnotation,
} from '../annotation/annotationState';
import { outsideBatch } from '../batch';
import { selectInitialSegmentations } from '../../display/evaluation';
import { releaseMask } from '../unload';
import {
  retireActions,
  guard,
  segmentationEntries,
  segmentationEntry,
} from '../records';

/**
 * Removes the segmentation from the segmentation state manager and its representations from all viewports
 *
 * @triggers SEGMENTATION_REMOVED
 *
 * @param segmentationId - The id of the segmentation
 */
export function removeSegmentation(segmentationId: string): boolean {
  outsideBatch();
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
  if (entry) retireActions([entry]);
  selectInitialSegmentations();
  return true;
}

/**
 * Removes all segmentations from the segmentation state manager and their representations from all viewports
 *
 * @triggers SEGMENTATION_REMOVED for each segmentation
 */
export function removeAllSegmentations(): void {
  outsideBatch();
  const records = Array.from(segmentationEntries());
  for (const record of records) releaseMask(record);
  retireActions(records, 'segmentations');
}
