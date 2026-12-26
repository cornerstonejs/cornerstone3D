import { utilities } from '@cornerstonejs/core';
import type { InitializedOperationData } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import IslandRemoval from '../../../../utilities/segmentation/islandRemoval';

/**
 * Cleans the stroke up before it is stored or shown as a proposal.
 * External islands are areas of the stroke that no path of the segment connects
 * with the clicked/dragged over points. They leave the stroke, so whatever was
 * there before stays there. Internal islands are areas without a segment that
 * are entirely surrounded by voxels connected to those points. They are filled.
 */
export default {
  [StrategyCallbacks.OnInteractionEnd]: (
    operationData: InitializedOperationData
  ) => {
    const { segmentIndex, labelValue, viewport, activeStrategy, draft } =
      operationData;
    if (
      activeStrategy !== 'THRESHOLD_INSIDE_SPHERE_WITH_ISLAND_REMOVAL' ||
      segmentIndex === null ||
      !draft
    )
      return;

    const label = labelValue ?? segmentIndex;
    const { view, memo } = draft;
    const stroke = new utilities.VoxelManager<number>(view.dimensions, {
      _get: memo.voxelManager.getAtIndex,
      // Never erase what was stored before, and never fill another segment.
      _set: (index, value) =>
        value === label
          ? draft.isEmpty(index) && view.setAtIndex(index, label) !== false
          : draft.putBack(index),
    });
    stroke.sourceVoxelManager = view;
    const islandRemoval = new IslandRemoval();
    if (!islandRemoval.initialize(viewport, stroke, { segmentIndex: label }))
      return;
    islandRemoval.floodFillSegmentIsland();
    islandRemoval.removeExternalIslands();
    islandRemoval.removeInternalIslands();
  },
};
