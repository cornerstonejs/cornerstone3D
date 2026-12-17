import type { InitializedOperationData } from '../BrushStrategy';
import {
  pendingValue,
  touchPendingVoxel,
} from '../../../../display/draftProjection';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import {
  getEntry,
  checkWrite,
  isCurrent,
  type Entry,
} from '../../../../stateManagement/records';

// A single stroke can visit the same segment thousands of times. Reuse
// its identity, never the lock decision. Reloading a segmentation or
// reusing a segment index must resolve the new owner.
const owners = new WeakMap<InitializedOperationData, Map<number, Entry>>();
function occupiedSegment(data: InitializedOperationData, segmentIndex: number) {
  let entries = owners.get(data);
  const owner = entries?.get(segmentIndex);
  if (
    owner &&
    owner.target.segmentationId === data.segmentationId &&
    isCurrent(owner)
  )
    return owner;
  const current = getEntry({
    segmentationId: data.segmentationId,
    segmentIndex,
  });
  if (current) {
    if (!entries) {
      entries = new Map();
      owners.set(data, entries);
    }
    entries.set(segmentIndex, current);
  }
  return current;
}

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
      labelmapEditTransaction,
    } = data;
    const existing = segmentationVoxelManager.getAtIndex(index);
    const occupant = labelToSegmentIndex?.[existing] ?? existing;
    const active = segmentIndex === 0 ? 0 : (labelValue ?? segmentIndex);
    const value = centerSegmentIndexInfo?.segmentIndex ?? active;
    if (segmentsLocked?.includes(occupant)) return;
    if (existing === value) {
      // A regular erase over an unaccepted prediction has no stored label
      // to change. Apply the same ownership and lock checks to the proposal.
      if (value !== 0 || data.draft) return;
      const label = pendingValue(segmentationVoxelManager, index);
      if (!label || (active && label !== active)) return;
      const segment = labelToSegmentIndex?.[label] ?? label;
      if (segmentsLocked?.includes(segment)) return;
      const pending = occupiedSegment(data, segment);
      if (pending && checkWrite(pending).allowed)
        touchPendingVoxel(memo, index);
      return;
    }

    // "Use center" erases only the active label. Never paint an unrelated
    // label just because it happened to be under the center of the brush.
    if (active && (value === 0 ? existing !== active : value !== active))
      return;
    const owner = occupant > 0 && occupiedSegment(data, occupant);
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
