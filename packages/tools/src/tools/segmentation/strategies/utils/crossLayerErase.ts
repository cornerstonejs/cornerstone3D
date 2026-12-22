import {
  segmentationEntry,
  editEntry,
} from '../../../../stateManagement/records';
import { triggerSegmentationDataModified } from '../../../../stateManagement/segmentation/triggerSegmentationEvents';
import { getVoxelManagerDimensionGroup } from '../../../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { cache, type Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../../types/SegmentationStateTypes';
import { EditRules, Role } from '../../../../utilities/segmentation/editRules';
import { LabelmapFrame } from '../../../../utilities/segmentation/labelmapFrame';
import { VoxelRuns } from '../../../../utilities/segmentation/voxelRuns';
import type { InitializedOperationData } from '../BrushStrategy';

/**
 * Take the voxels that this fill claimed from segments on other layers. The
 * fill lists exactly the voxels that passed its shape, its threshold and every
 * lock, including those that the segment already had. The whole shape would
 * also erase labels where the brush painted nothing.
 */
function eraseCrossLayerOverwrites(data: InitializedOperationData): number[] {
  const { segmentationId, segmentIndex, claimed, memo, viewport } = data;
  if (!claimed?.size || !data.overwritePolicy) return [];
  const target = editEntry({ segmentationId, segmentIndex });
  if (!target) return [];
  const rules = new EditRules(target, data.overwritePolicy);
  if (!rules.others.length) return [];
  const pixels = data.segmentationVoxelManager;
  const volumeId = 'volumeId' in data ? data.volumeId : undefined;
  const frame = new LabelmapFrame(
    segmentationEntry(segmentationId).data() as Segmentation,
    rules.labelmapId,
    pixels,
    {
      volume: volumeId && cache.getVolume(volumeId),
      imageId: volumeId ? undefined : data.imageId,
      viewport,
    },
    getVoxelManagerDimensionGroup(pixels)
  );

  const erased = new Map<Types.IVoxelManager<number>, VoxelRuns>();
  const segments = new Set<number>();
  const slices = new Set<number>();
  for (const index of claimed) {
    const slice = Math.floor(index / frame.size);
    for (const id of rules.others) {
      const roles = rules.rolesOn(id);
      for (const store of frame.at(slice, id)) {
        const at = store.offset + (index - slice * frame.size);
        const label = store.pixels.getAtIndex(at);
        if (roles[label] !== Role.Replaced) continue;
        let runs = erased.get(store.pixels);
        if (!runs)
          erased.set(store.pixels, (runs = new VoxelRuns(store.pixels)));
        runs.add(at, label, 0);
        segments.add(rules.segments.get(id).get(label).target.segmentIndex);
        slices.add(slice);
      }
    }
  }
  if (!slices.size) return [];
  for (const runs of erased.values()) runs.apply(false, true);

  // These writes bypass the memo's own voxel manager, which belongs to the
  // painted layer. Every segment that lost a voxel guards the step.
  const replay = (undo: boolean) => {
    for (const runs of erased.values()) runs.apply(undo);
  };
  const all = [...erased.values()];
  if (memo)
    [...segments].forEach((index, n) =>
      (memo.postSteps ||= []).push({
        segmentIndex: index,
        canRestore: (undo) =>
          (!n && all.some((runs) => runs.restorable(undo))) || 'superseded',
        undo: () => n || replay(true),
        redo: () => n || replay(false),
        onRestored: () => n || triggerSegmentationDataModified(segmentationId),
      })
    );
  return [...slices];
}

export { eraseCrossLayerOverwrites };
