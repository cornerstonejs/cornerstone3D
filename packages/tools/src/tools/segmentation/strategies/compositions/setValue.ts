import type { InitializedOperationData } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';

/**
 * Add one voxel of the brush shape to the stroke. The stroke applies the same
 * rules as every other edit: which segments lose the voxel, and which lock
 * keeps the mark out.
 */
export default {
  [StrategyCallbacks.INTERNAL_setValue]: (
    data: InitializedOperationData,
    { index }
  ) => {
    const {
      centerSegmentIndexInfo,
      labelValue,
      segmentIndex,
      segmentationVoxelManager,
    } = data;
    // "Use center" paints or erases with the label under the pointer. The
    // stroke never paints a label of another segment.
    const value =
      centerSegmentIndexInfo?.segmentIndex ??
      (segmentIndex === 0 ? 0 : (labelValue ?? segmentIndex));
    segmentationVoxelManager.setAtIndex(index, value);
  },
};
