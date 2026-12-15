import { fitsLabel } from '../../stateManagement/segmentation/labelmapModel/normalizeLabelmapSegmentationData';
import { prepareSelectedSegment } from '../../stateManagement/segmentation/addSegment';
import { check } from '../../display/evaluation';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { LabelmapRestoreStep } from './createLabelmapMemo';
import {
  resolveLabelmapForSegment,
  bindingForEdit,
  getLockedVoxelsOnOtherLayers,
  getSegmentBinding,
  getSegmentsOnLabelmap,
  moveSegmentToPrivateLabelmap,
  resolveLabelmapLayerEditTarget,
} from '../../stateManagement/segmentation/labelmapModel';
import { resolveOverwriteSegmentIndices } from '../../tools/segmentation/strategies/utils/overwritePolicy';
import {
  checkWrite,
  getEntry,
  type Entry,
} from '../../stateManagement/records';
import type { MaskDelta } from './maskDelta';
import { VoxelRuns } from './voxelRuns';

type Pixels = Types.IVoxelManager<number>;
export type Scan = (visit: (value: number, index: number) => void) => void;

/** Resolve paint and erase against current bindings and protection. Only a
 * real overlap moves the target to a private layer. Record all layers and
 * their owners in the same step. Undo also restores the preview. */
export function planLabelmapWrite({
  entry,
  source,
  scan,
  delta,
  viewport,
  imageId,
  dimensionGroupNumber,
  omitted,
  overwrite = false,
  previewOnly = false,
  growSeeds = false,
}: {
  entry: Entry;
  source: Pixels;
  scan: Scan;
  delta?: MaskDelta;
  viewport?: Types.IViewport;
  imageId?: string;
  dimensionGroupNumber?: number;
  /** During acceptance the draft already owns its validated changes. Retain
   * only the exceptions so a later Undo cannot reintroduce them. */
  omitted?: (index: number, blocked?: boolean) => void;
  overwrite?: boolean;
  previewOnly?: boolean;
  growSeeds?: boolean;
}) {
  const { segmentationId, segmentIndex } = entry.target;
  const mask = entry.parent.data() as Segmentation;
  const layer = resolveLabelmapForSegment(mask, segmentIndex);
  const binding = bindingForEdit(mask, segmentIndex);
  const targetOptions = {
    viewport,
    sourceLayer: layer,
    imageId,
    dimensionGroupNumber,
    preferVolume: !imageId,
  };
  const segmentsLocked = [...entry.parent.children]
    .filter((item) => item.target.segmentIndex && !checkWrite(item).allowed)
    .map((item) => item.target.segmentIndex);
  // Multi-label classification propagates each editable seed into empty
  // space on its own layer. It cannot clear a seed or another layer.
  const seeds = new Map<number, number>();
  if (growSeeds) {
    for (const childIndex of getSegmentsOnLabelmap(mask, binding.labelmapId)) {
      if (segmentsLocked.includes(childIndex)) continue;
      if (
        viewport &&
        !check(viewport, 'paint', { segmentationId, segmentIndex: childIndex })
          .allowed
      )
        continue;
      seeds.set(getSegmentBinding(mask, childIndex).labelValue, childIndex);
    }
  }
  const replace = growSeeds
    ? []
    : overwrite
      ? Object.keys(mask.segments)
          .map(Number)
          .filter((i) => i !== segmentIndex)
      : resolveOverwriteSegmentIndices({
          segmentationId,
          segmentIndex,
          viewport,
          segmentsLocked,
        });
  const lockedLayers = getLockedVoxelsOnOtherLayers(
    mask,
    binding?.labelmapId,
    segmentsLocked,
    targetOptions
  );
  const otherLayers = getLockedVoxelsOnOtherLayers(
    mask,
    binding?.labelmapId,
    replace,
    targetOptions
  ).map((other) => ({ ...other, writes: new VoxelRuns(other.voxelManager) }));

  const occupied = new Set<number>();
  const changedSegments = new Set<number>();
  const label = binding?.labelValue ?? segmentIndex;
  if (!fitsLabel(source, label))
    throw new RangeError('Label does not fit the target voxel type');
  // A prepared mask already contains the exact differences from its verified
  // input. Only protected siblings can exclude some of those voxels now.
  if (previewOnly && !segmentsLocked.length) return;
  if (
    delta &&
    delta.label === label &&
    !lockedLayers.length &&
    !otherLayers.length &&
    delta.matches(source)
  ) {
    const finish = prepareSelectedSegment(entry);
    return {
      affected: [entry],
      abort: () => finish?.(false),
      slices: [...delta.slices],
      moved: false,
      canRestore: () => true as const,
      apply(undo: boolean, first = false) {
        const changed = delta.apply(source, undo, first);
        if (first) finish?.(changed);
        return changed;
      },
    };
  }
  const frame = source.dimensions[0] * source.dimensions[1];
  const slices = new Set<number>();
  let writes = new VoxelRuns(source);
  let split = false;
  const length = source.getScalarDataLength();
  scan((value, index) => {
    if (!Number.isInteger(index) || index < 0 || index >= length)
      throw new RangeError('Voxel outside the labelmap');
    const old = source.getAtIndex(index) ?? 0;
    if (growSeeds && (old || !seeds.has(value))) return;
    const after = growSeeds ? value : value ? label : 0;
    if (old === after && !overwrite) return omitted?.(index);
    const occupant = old && (layer?.labelToSegmentIndex?.[old] ?? old);
    if (occupant && segmentsLocked.includes(occupant))
      return omitted?.(index, true);
    if (
      value &&
      lockedLayers.some(({ voxelManager, labelValues }) =>
        labelValues.has(voxelManager.getAtIndex(index))
      )
    )
      return omitted?.(index, true);
    if (previewOnly) return;
    if (old !== after) {
      if (growSeeds && value !== label) changedSegments.add(seeds.get(value));
      if (occupant && occupant !== segmentIndex) {
        occupied.add(occupant);
        if (!overwrite && value && !replace.includes(occupant)) split = true;
      }
      writes.add(index, old, after);
      slices.add(Math.floor(index / frame));
    }
    if (!value && !overwrite) return;
    for (const other of otherLayers) {
      const otherValue = other.voxelManager.getAtIndex(index);
      if (!other.labelValues.has(otherValue)) continue;
      changedSegments.add(other.segmentByValue?.[otherValue] ?? otherValue);
      other.writes.add(index, otherValue, 0);
      slices.add(Math.floor(index / frame));
    }
  });
  if (previewOnly || !slices.size) return;

  const finishSegment = prepareSelectedSegment(entry);
  let move: LabelmapRestoreStep;
  if (split) {
    try {
      const fresh = moveSegmentToPrivateLabelmap(mask, segmentIndex, {
        moveStepCallback: (step) => {
          move = step;
        },
      });
      if (!move) {
        finishSegment?.(false);
        return;
      }
      const destination = resolveLabelmapLayerEditTarget(
        fresh,
        targetOptions
      ).voxelManager;
      if (!destination)
        throw new Error('Missing labelmap for the accepted stroke');
      const paint = getSegmentBinding(mask, segmentIndex).labelValue;
      const moved = new VoxelRuns(destination);
      writes.forEach((index, _before, after) =>
        moved.add(index, destination.getAtIndex(index) ?? 0, after ? paint : 0)
      );
      writes = moved;
    } catch (error) {
      move?.undo();
      finishSegment?.(false);
      throw error;
    }
  } else {
    for (const index of occupied) changedSegments.add(index);
  }

  const affected = [entry];
  for (const index of changedSegments) {
    const child = getEntry({ segmentationId, segmentIndex: index });
    if (child) affected.push(child);
  }
  return {
    affected,
    abort() {
      move?.undo();
      finishSegment?.(false);
    },
    slices: move ? undefined : [...slices].sort((a, b) => a - b),
    moved: !!move,
    canRestore(undo: boolean) {
      return move?.canRestore?.(undo) ?? true;
    },
    apply(undo: boolean, first = false) {
      if (!undo && !first) move?.redo();
      let changed = writes.apply(undo, first, omitted);
      for (const other of otherLayers) {
        if (other.writes.apply(undo, first)) changed = true;
      }
      if (undo) move?.undo();
      if (first) {
        move?.commit?.();
        finishSegment?.(changed || !!move);
      }
      return changed || !!move;
    },
  };
}
