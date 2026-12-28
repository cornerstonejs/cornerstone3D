import { displaySetRegistry, type Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import {
  getRenderPlanLayer,
  getSourceRenderPlanLayer,
} from '../../../utilities/viewport/getRenderPlanLayer';
import { segmentationPlace } from './segmentationPlace';

/** A mask follows its own reference series in a fusion. A mask without
 * a mounted reference follows the source, as it does with one series. */
export function sourceSlabThickness(
  viewport: Types.IViewport,
  segmentation?: Segmentation
): number {
  const source = getSourceRenderPlanLayer(viewport);
  if (!source) return 0;
  const shown =
    segmentation && viewport.getDisplaySets?.({ includeSegmentations: false });
  if (!shown || shown.length < 2) return source.slab ?? 0;

  const place = segmentationPlace(segmentation);
  let reference = shown.find(
    ({ displaySetId }) => displaySetId === place.displaySetId
  );
  if (!reference && place.volumeId) {
    reference = shown.find(
      ({ options }) =>
        (options as { volumeId?: string })?.volumeId === place.volumeId
    );
  }
  if (!reference) {
    for (const id of [place.referencedImageId, place.volumeId]) {
      if (!id) continue;
      const ids = new Set(displaySetRegistry.findIds(id));
      reference = shown.find(({ displaySetId }) => ids.has(displaySetId));
      if (reference) break;
    }
  }
  return (
    getRenderPlanLayer(viewport, reference?.displaySetId)?.slab ??
    source.slab ??
    0
  );
}
