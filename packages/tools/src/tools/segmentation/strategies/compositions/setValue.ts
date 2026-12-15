import type { InitializedOperationData } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import { getEntry, checkWrite } from '../../../../stateManagement/records';

export default {
  [StrategyCallbacks.INTERNAL_setValue]: (
    data: InitializedOperationData,
    { index }
  ) => {
    const {
      segmentsLocked,
      memo,
      segmentationVoxelManager,
      centerSegmentIndexInfo,
      segmentIndex,
      labelValue,
      labelToSegmentIndex,
      segmentationId,
      labelmapEditTransaction,
    } = data;
    const existing = segmentationVoxelManager.getAtIndex(index);
    const occupant = labelToSegmentIndex?.[existing] ?? existing;
    const active = segmentIndex === 0 ? 0 : (labelValue ?? segmentIndex);
    const value = centerSegmentIndexInfo?.segmentIndex ?? active;
    if (existing === value || segmentsLocked?.includes(occupant)) return;

    // "Use center" erases only the active label. Never paint an unrelated
    // label just because it happened to be under the center of the brush.
    if (active && (value === 0 ? existing !== active : value !== active))
      return;
    const owner =
      occupant > 0 && getEntry({ segmentationId, segmentIndex: occupant });
    if (owner && !checkWrite(owner).allowed) return;
    if (
      value &&
      labelmapEditTransaction?.lockedVoxelsOnOtherLayers?.some(
        ({ voxelManager, labelValues }) =>
          labelValues.has(voxelManager.getAtIndex(index))
      )
    )
      return;
    memo.voxelManager.setAtIndex(index, value);
  },
};
