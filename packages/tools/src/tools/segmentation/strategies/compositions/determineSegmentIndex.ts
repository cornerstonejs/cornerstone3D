import type { Types } from '@cornerstonejs/core';
import type { InitializedOperationData } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import { sliceAxisOf } from '../utils/sliceAxisOf';

/** Stands for a segment on another layer. A stroke paints only its own label. */
const OTHER_LABEL = -1;

/**
 * With `useCenterSegmentIndex` the start of the stroke decides whether it fills
 * or erases, so the user can push the border of a segment to either side:
 *
 * 1. The active segment is nowhere under the brush: fill with it.
 * 2. The pointer is on the active segment: fill with it.
 * 3. The pointer is on an empty voxel, and the active segment is under another
 *    part of the brush: erase the active segment.
 * 4. The pointer is on another segment of any layer: paint nothing.
 */
export default {
  [StrategyCallbacks.OnInteractionStart]: (
    operationData: InitializedOperationData
  ) => {
    const {
      segmentIndex,
      labelValue,
      segmentationVoxelManager,
      centerIJK,
      centerSegmentIndexInfo: info,
      isInObject,
      isInObjectBoundsIJK,
      viewPlaneNormal,
      segmentationImageData,
      configuration,
      draft,
    } = operationData;

    info.segmentIndex = null;
    info.hasSegmentIndex = false;
    if (
      !configuration?.useCenterSegmentIndex ||
      !centerIJK ||
      !isInObjectBoundsIJK
    )
      return;

    // Look under the brush. The voxel manager knows only the bounds of what
    // was written through it, and nothing about a segment that was loaded.
    const boundsIJK = [...isInObjectBoundsIJK] as Types.BoundsIJK;
    const axis = sliceAxisOf(segmentationImageData, viewPlaneNormal);
    if (axis !== undefined)
      boundsIJK[axis] = [centerIJK[axis], centerIJK[axis]];

    segmentationVoxelManager.forEach(
      ({ value }) => {
        info.hasSegmentIndex ||= value === (labelValue ?? segmentIndex);
      },
      { imageData: segmentationImageData, isInObject, boundsIJK }
    );
    const { dimensions } = segmentationVoxelManager;
    if (
      !info.hasSegmentIndex ||
      centerIJK.some((value, i) => value < 0 || value >= dimensions[i])
    )
      return;
    const center = segmentationVoxelManager.toIndex(centerIJK);
    const held = segmentationVoxelManager.getAtIndex(center);
    info.segmentIndex = held || draft?.isEmpty(center) ? held : OTHER_LABEL;
  },
};
