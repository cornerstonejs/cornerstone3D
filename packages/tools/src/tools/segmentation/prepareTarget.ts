import type { Types } from '@cornerstonejs/core';
import { check } from '../../display/evaluation';
import { editEntry } from '../../stateManagement/records';
import { prepareLayer } from '../../utilities/segmentation/separateLayers';

/**
 * A tool draws on one mask image for each slice. Give the segment a layer that
 * has one before the first mark. Call this when the pointer goes down and never
 * on hover. Nobody sees it, and Undo and Redo do not notice.
 */
export function prepareTarget(
  viewport: Types.IViewport,
  target: { segmentationId: string; segmentIndex: number }
): void {
  if (!check(viewport, 'paint', target).allowed) return;
  const entry = editEntry(target);
  if (entry) prepareLayer(entry);
}
