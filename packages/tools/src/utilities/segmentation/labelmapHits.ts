import type { Types } from '@cornerstonejs/core';
import { describe } from '../../display/evaluation';
import { scopeContext } from '../../display/scope';
import { getEntry } from '../../stateManagement/records';
import {
  getLabelmaps,
  getSegmentIndexForLabelValue,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  labelAt,
  resolveLabelmapGrid,
} from '../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import type { Segmentation } from '../../types';

/** Scan in layer order. A data query has no visibility filter. Picking a
 * visible segment and deciding whether the user may edit it are separate. */
export function* labelmapHits(
  mask: Segmentation,
  point: Types.Point3,
  viewport?: Types.IViewport
) {
  let context: ReturnType<typeof scopeContext>;
  for (const layer of getLabelmaps(mask)) {
    const grid = resolveLabelmapGrid(mask, layer, viewport);
    const value = grid && labelAt(grid, point);
    if (!value) continue;
    const segmentIndex = getSegmentIndexForLabelValue(
      mask,
      layer.labelmapId,
      value
    );
    if (viewport) {
      const entry = getEntry({
        segmentationId: mask.segmentationId,
        segmentIndex,
      });
      if (
        entry &&
        !describe((context ??= scopeContext(viewport)), entry)?.visible
      )
        continue;
    }
    yield { grid, value, segmentIndex };
  }
}
