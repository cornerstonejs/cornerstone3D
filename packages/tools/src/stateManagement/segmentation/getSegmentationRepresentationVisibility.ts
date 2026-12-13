import { getSegmentationRepresentation } from './getSegmentationRepresentation';
import { uniqueViewport } from '../../display/mounted';
import { describe } from '../../display/evaluation';
import { scopeContext } from '../../display/scope';
import { segmentationEntry } from '../../display/targets';
import type { Types } from '@cornerstonejs/core';
import type { SegmentationRepresentations } from '../../enums';

/**
 * Returns the visibility of a segmentation representation in a specific viewport.
 * @param viewportId - The ID of the viewport.
 * @param segmentationId - The ID of the segmentation.
 * @param type - The type of the segmentation representation.
 * @returns The visibility of the segmentation representation in the viewport.
 */
export function getSegmentationRepresentationVisibility(
  viewportId: string | Types.IViewport,
  specifier: {
    segmentationId: string;
    type: SegmentationRepresentations;
  }
): boolean {
  const pane =
    typeof viewportId === 'string' ? uniqueViewport(viewportId) : viewportId;
  const entry = segmentationEntry(specifier.segmentationId);
  if (pane && entry) {
    const status = describe(scopeContext(pane), entry);
    return (
      status.visible &&
      (!specifier.type || status.representation === specifier.type)
    );
  }
  return getSegmentationRepresentation(viewportId, specifier)?.visible ?? false;
}
