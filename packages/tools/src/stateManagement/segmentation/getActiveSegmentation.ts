import type { Types } from '@cornerstonejs/core';
import { activeSegmentationEntry } from '../../display/evaluation';
import { scopeContext } from '../../display/scope';
import { uniqueViewport } from '../../display/mounted';
import type { Segmentation } from '../../types';

/**
 * Retrieves the active segmentation representation for a given viewport.
 *
 * @param viewportId - The ID of the viewport.
 * @returns The active segmentation representation, or undefined if not found.
 */
export function getActiveSegmentation(
  viewportId: string | Types.IViewport
): Segmentation | undefined {
  const viewport =
    typeof viewportId === 'string' ? uniqueViewport(viewportId) : viewportId;
  if (viewport)
    return activeSegmentationEntry(
      scopeContext(viewport)
    )?.data() as Segmentation;
  return undefined;
}
