import { frameMemos } from '../../internal/frameStroke';
import { VoxelReplay } from './voxelReplay';
import { coverPendingVoxels } from '../../display/draftProjection';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import {
  getEntry,
  guardMemo,
  segmentationEntry,
} from '../../stateManagement/records';
import { utilities } from '@cornerstonejs/core';
import { combineStatus } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/triggerSegmentationEvents';
import type { Types } from '@cornerstonejs/core';
import { getVoxelManagerDimensionGroup } from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';

const { VoxelManager, RLEVoxelMap } = utilities;

/**
 * A side effect of a stroke that is not captured by the memo's own history
 * voxel manager: cross-layer erases, a segment moving to a private
 * labelmap layer (layer registration + binding change + bulk voxel move), or a
 * committed sibling memo from before a mid-stroke voxel-manager swap. Steps
 * make the whole stroke restorable as one undo/redo unit.
 */
export type LabelmapRestoreStep = {
  canRestore?: Types.Memo['canRestore'];
  /** Tell observers, after the whole stroke was restored. */
  onRestored?: Types.Memo['onRestored'];
  segmentIndex?: number;
  /** Capture the layer after a composite stroke (and after reversing it). */
  commit?: () => void;
  afterUndo?: () => void;
  undo: () => void;
  redo: () => void;
};

/**
 * The labelmap memo state, extending from the base Memo state
 */
export type LabelmapMemo = Types.Memo & {
  /** A stored byte can stand for a different public index on each layer. */
  labelToSegmentIndex?: Record<number, number>;
  /** The base segmentation voxel manager */
  segmentationVoxelManager: Types.IVoxelManager<number>;
  /** The history remembering voxel manager */
  voxelManager: Types.IVoxelManager<number>;
  /** The redo and undo voxel managers */
  redoVoxelManager?: Types.IVoxelManager<number>;
  undoVoxelManager?: Types.IVoxelManager<number>;
  memo?: LabelmapMemo;
  /** A unique identifier for this memo */
  id: string;
  /**
   * Steps that happened chronologically BEFORE this memo's voxel writes
   * (earlier same-stroke memo on another layer, a segment move to a
   * private layer).
   */
  priorSteps?: LabelmapRestoreStep[];
  /**
   * Steps that happened chronologically AFTER/DURING this memo's voxel writes
   * (cross-layer overwrite erases).
   */
  postSteps?: LabelmapRestoreStep[];
};

/**
 * Creates a labelmap memo instance.  Does not push it to the
 * stack, which is handled externally.
 */
export function createLabelmapMemo<T>(
  segmentationId: string,
  segmentationVoxelManager: Types.IVoxelManager<T>
) {
  return createRleMemo(segmentationId, segmentationVoxelManager);
}

/**
 * Wraps a committed memo so it can ride along as a step of another memo (used
 * when a stroke's target voxel manager swaps mid-stroke, e.g. a segment moves
 * to a private labelmap layer part-way through a drag).
 */
export function memoAsStep(memo: LabelmapMemo): LabelmapRestoreStep {
  return {
    canRestore: (undo, presence) => memo.canRestore?.(undo, presence) ?? true,
    onRestored: (undo) => memo.onRestored?.(undo),
    undo: () => memo.restoreMemo(true),
    redo: () => memo.restoreMemo(false),
  };
}

/**
 * A restore memo function.  This restores the memo's own voxel changes plus
 * any recorded steps, in reverse-chronological order for undo and
 * chronological order for redo, so a stroke that moved a segment across
 * layers or erased other layers restores as one consistent unit. It sends no
 * event. `onRestored` does, once history has moved.
 */
export function restoreMemo(isUndo?: boolean) {
  const undo = isUndo !== false;
  const priorSteps: LabelmapRestoreStep[] = this.priorSteps ?? [];
  const postSteps: LabelmapRestoreStep[] = this.postSteps ?? [];

  const restoreVoxelChanges = () => {
    const { segmentationVoxelManager, undoVoxelManager, redoVoxelManager } =
      this;
    this.restored = false;
    if (!redoVoxelManager) {
      // Steps-only memo (no voxel writes of its own)
      return;
    }
    const replay: VoxelReplay = (this.replay ??= new VoxelReplay());
    redoVoxelManager.forEach(({ index, value }) => {
      if (
        replay.write(
          segmentationVoxelManager,
          index,
          undoVoxelManager.getAtIndex(index) ?? 0,
          value ?? 0,
          undo
        )
      )
        this.restored = true;
    });
  };

  if (undo) {
    for (let i = postSteps.length - 1; i >= 0; i--) {
      postSteps[i].undo();
    }
    restoreVoxelChanges();
    for (let i = priorSteps.length - 1; i >= 0; i--) {
      priorSteps[i].undo();
    }
    if (priorSteps.length > 1)
      for (const step of priorSteps) step.afterUndo?.();
  } else {
    for (const step of priorSteps) {
      step.redo();
    }
    restoreVoxelChanges();
    for (const step of postSteps) {
      step.redo();
    }
  }
}

/** One event for the voxels of this layer, and those of the recorded steps. */
export function onRestored(undo: boolean) {
  for (const step of [...(this.priorSteps ?? []), ...(this.postSteps ?? [])])
    step.onRestored?.(undo);
  if (!this.restored) return;
  const pixels = undo ? this.undoVoxelManager : this.redoVoxelManager;
  const slices = pixels.getArrayOfModifiedSlices();
  const dimensionGroupNumber = getVoxelManagerDimensionGroup(
    this.segmentationVoxelManager
  );
  if (dimensionGroupNumber) {
    triggerSegmentationDataModified(this.segmentationId, slices, undefined, {
      dimensionGroupNumber,
    });
  } else {
    triggerSegmentationDataModified(this.segmentationId, slices);
  }
}

/** Whether a voxel of this layer still holds what the stroke left there. */
function restorable(memo, undo: boolean) {
  const { segmentationVoxelManager, undoVoxelManager, redoVoxelManager } = memo;
  const replay: VoxelReplay = (memo.replay ??= new VoxelReplay());
  let found = false;
  redoVoxelManager?.forEach(({ index, value }) => {
    found ||= replay.owns(
      segmentationVoxelManager,
      index,
      (undo ? value : undoVoxelManager.getAtIndex(index)) ?? 0
    );
  });
  return found;
}

/**
 * Creates an RLE memo state that stores additional changes to the voxel
 * map.
 */
export function createRleMemo<T>(
  segmentationId: string,
  segmentationVoxelManager: Types.IVoxelManager<T>
) {
  const voxelManager = VoxelManager.createRLEHistoryVoxelManager(
    segmentationVoxelManager
  );
  const owner = segmentationEntry(segmentationId);
  const map = (owner?.data() as Segmentation)?.representationData?.Labelmap;
  const state = {
    owner,
    labelToSegmentIndex:
      map?.labelmaps?.[map.primaryLabelmapId]?.labelToSegmentIndex,
    segmentationId,
    restoreMemo,
    onRestored,
    commitMemo,
    segmentationVoxelManager,
    voxelManager,
    id: utilities.uuidv4(),
    operationType: 'labelmap',
  };
  return state;
}

/**
 * This is a member function of a memo that causes the completion of the
 * storage - that is, it copies the RLE data and creates a reverse RLE map
 */
function commitMemo() {
  if (this.redoVoxelManager || this.committed) {
    return !!this.committed;
  }
  const frames = frameMemos.get(this);
  if (frames) {
    frameMemos.delete(this);
    for (const frame of frames.values()) {
      if (frame.commitMemo()) (this.postSteps ??= []).push(memoAsStep(frame));
    }
  }
  const hasSteps = !!(this.priorSteps?.length || this.postSteps?.length);
  if (!this.voxelManager.modifiedSlices.size) {
    // Erasing pending voxels alone is a step too. It changes no stored voxel.
    const cover = coverPendingVoxels(this.segmentationVoxelManager, this);
    if (cover) (this.postSteps ??= []).push(cover);
    if (!cover && !hasSteps) return false;
    return finish(this, new Set());
  }
  const { segmentationVoxelManager } = this;
  const undoVoxelManager = VoxelManager.createRLEHistoryVoxelManager(
    segmentationVoxelManager
  );
  // @ts-expect-error
  RLEVoxelMap.copyMap(undoVoxelManager.map, this.voxelManager.map);
  for (const key of this.voxelManager.modifiedSlices.keys()) {
    undoVoxelManager.modifiedSlices.add(key);
  }
  this.undoVoxelManager = undoVoxelManager;
  const redoVoxelManager = VoxelManager.createRLEVolumeVoxelManager<number>({
    dimensions: this.segmentationVoxelManager.dimensions,
  });
  this.redoVoxelManager = redoVoxelManager;
  const indices = new Set<number>();
  undoVoxelManager.forEach(({ index, pointIJK, value }) => {
    const currentValue = segmentationVoxelManager.getAtIJKPoint(pointIJK);
    if (currentValue === value) {
      return;
    }
    redoVoxelManager.setAtIndex(index, currentValue);
    for (const label of [value, currentValue]) {
      if (typeof label === 'number' && label > 0)
        indices.add(this.labelToSegmentIndex?.[label] ?? label);
    }
  });
  const cover = coverPendingVoxels(
    segmentationVoxelManager,
    this,
    redoVoxelManager
  );
  if (!indices.size && !hasSteps && !cover) return false;
  if (cover) (this.postSteps ??= []).push(cover);
  return finish(this, indices);
}

/** Capture only the labels actually changed, including erased siblings. */
function finish(memo, indices: Set<number>) {
  if (memo.committed) return true;
  const steps: LabelmapRestoreStep[] = [
    ...(memo.priorSteps ?? []),
    ...(memo.postSteps ?? []),
  ];
  for (const step of steps) {
    step.commit?.();
    if (step.segmentIndex) indices.add(step.segmentIndex);
  }
  memo.canRestore = (undo, presence) => {
    // The other members of a group can still change the voxels.
    if (presence) return true;
    const states = steps.map((step) => step.canRestore?.(undo) ?? true);
    if (memo.redoVoxelManager)
      states.push(restorable(memo, undo) || 'superseded');
    return combineStatus(states);
  };
  if (memo.owner) {
    const affected = [...indices]
      .map((segmentIndex) =>
        getEntry({ segmentationId: memo.segmentationId, segmentIndex })
      )
      .filter(Boolean);
    guardMemo(memo, [memo.owner, ...affected]);
  }
  memo.committed = true;
  return true;
}
