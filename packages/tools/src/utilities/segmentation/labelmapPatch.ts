import { cache, type Types } from '@cornerstonejs/core';
import { prepareSelectedSegment } from '../../stateManagement/segmentation/addSegment';
import {
  getLabelmap,
  getSegmentBinding,
  moveSegmentToPrivateLabelmap,
} from '../../stateManagement/segmentation/labelmapModel';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/events/triggerSegmentationDataModified';
import { getLabelmapPixels } from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import type { Entry } from '../../stateManagement/records';
import type { SegmentLabelmapBindingState } from '../../types/LabelmapTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { LabelmapRestoreStep } from './createLabelmapMemo';
import {
  layerVolume,
  type LabelmapFrame,
  type SliceStore,
} from './labelmapFrame';
import { EditRules } from './editRules';
import type { MaskDelta } from './maskDelta';
import type { OverwritePolicy } from './overwritePolicy';
import type { LabelmapPlan, LayerWrite } from './planLabelmapWrite';

type Pixels = Types.IVoxelManager<number>;

/** A write that skips a voxel, because an application changed it since. */
export type Conflict = (write: LayerWrite, index: number) => void;

/** A planned change that can be applied, undone and redone as one unit. */
export type LabelmapPatch = {
  /** Every segment that gains or loses a voxel, or moves to a new layer. */
  affected: Entry[];
  moved: ReadonlySet<Entry>;
  slices?: number[];
  canRestore(undo: boolean): boolean | 'retired';
  /** Write the plan. An error puts everything back before it is thrown. */
  commit(): boolean;
  restore(undo: boolean, onConflict?: Conflict): boolean;
};

/** Find the pixels again by layer. The images decide whether they are still
 * the same, not the volume object that groups them. */
function livePixels(
  mask: Segmentation,
  labelmapId: string,
  store: SliceStore,
  { group }: LabelmapFrame
): Pixels | undefined {
  if (store.single)
    return cache.getImage(store.imageId)?.voxelManager as Pixels;
  const layer = getLabelmap(mask, labelmapId);
  return layer && getLabelmapPixels(layerVolume(mask, layer), group);
}

/** One event for everything that a patch wrote. Send it after the history
 * position has moved, so a listener sees a finished step. */
export function announcePatch(
  owner: Entry,
  { affected, slices }: LabelmapPatch,
  dimensionGroupNumber?: number
) {
  triggerSegmentationDataModified(
    owner.target.segmentationId,
    slices,
    affected.length === 1 ? affected[0].target.segmentIndex : undefined,
    { dimensionGroupNumber }
  );
}

/**
 * Store a prediction from its own compact rows. This is the common large
 * case: the preview adds to empty voxels, removes only its own segment, and no
 * segment on another layer is involved. Anything else needs a full plan.
 */
export function patchFromMask(
  target: Entry,
  policy: OverwritePolicy,
  frame: LabelmapFrame,
  changes: MaskDelta
): LabelmapPatch | undefined {
  const rules = new EditRules(target, policy);
  if (
    rules.others.length ||
    rules.labelmapId !== frame.labelmapId ||
    rules.label !== changes.label ||
    !changes.matches(frame.pixels)
  )
    return;
  const slices = [...changes.slices];
  const stores = slices.flatMap((slice) => frame.at(slice));
  const mask = () => target.parent.data() as Segmentation;
  return {
    affected: [target],
    moved: new Set(),
    slices,
    commit() {
      const finish = prepareSelectedSegment(target);
      try {
        changes.apply(frame.pixels, false, true);
      } catch (error) {
        finish?.(false);
        throw error;
      }
      finish?.(true);
      return true;
    },
    canRestore() {
      const now = getSegmentBinding(mask(), target.target.segmentIndex);
      return now?.labelmapId === rules.labelmapId &&
        now.labelValue === rules.label &&
        stores.every((store) => store.current())
        ? true
        : 'retired';
    },
    restore(undo) {
      const pixels = livePixels(mask(), rules.labelmapId, stores[0], frame);
      return changes.apply(pixels ?? frame.pixels, undo, false);
    },
  };
}

export function createPatch(
  owner: Entry,
  { writes, splits, affected, slices }: LabelmapPlan,
  targets: readonly Entry[]
): LabelmapPatch {
  const moves: LabelmapRestoreStep[] = [];
  const everyone = [...new Set([...affected, ...splits])];
  const bindings = new Map<Entry, SegmentLabelmapBindingState>();
  const mask = () => owner.data() as Segmentation;
  const written = writes.filter(({ runs }) => !runs.empty);

  function move(segment: Entry) {
    const { segmentIndex } = segment.target;
    const before = getSegmentBinding(mask(), segmentIndex)?.labelmapId;
    moveSegmentToPrivateLabelmap(mask(), segmentIndex, {
      moveStepCallback: (step) => moves.push(step),
    });
    const { labelmapId } = getSegmentBinding(mask(), segmentIndex);
    if (labelmapId === before)
      throw new Error('Could not give an overlapping segment its own layer');
    for (const write of written) {
      if (write.split !== segment) continue;
      const stores = write.stores.map((store) =>
        write.frame.singleImage
          ? write.frame.at(0, labelmapId)[0]
          : write.frame.at(store.offset / write.frame.size, labelmapId)[0]
      );
      if (!stores.every(Boolean))
        throw new Error('Missing labelmap for the overlapping segment');
      write.labelmapId = labelmapId;
      write.stores = stores;
      write.runs.bind(stores[0].pixels);
    }
  }

  return {
    affected: everyone,
    moved: splits,
    slices,
    commit() {
      const finish = targets.map((target) => prepareSelectedSegment(target));
      const applied: LayerWrite[] = [];
      try {
        for (const segment of splits) move(segment);
        for (const write of written) {
          applied.push(write);
          write.runs.apply(false, true);
        }
      } catch (error) {
        for (const { runs } of applied.reverse()) runs.revert();
        for (const step of moves.reverse()) step.undo();
        for (const done of finish) done?.(false);
        throw error;
      }
      for (const step of moves) step.commit?.();
      for (const done of finish) done?.(written.length > 0);
      for (const segment of everyone)
        bindings.set(segment, {
          ...getSegmentBinding(mask(), segment.target.segmentIndex),
        });
      return written.length > 0 || moves.length > 0;
    },
    canRestore(undo) {
      for (const step of undo ? [...moves].reverse() : moves) {
        const result = step.canRestore?.(undo) ?? true;
        if (result !== true) return result;
      }
      for (const [segment, { labelmapId, labelValue }] of bindings) {
        // The step of a move checks its own binding in both directions.
        if (splits.has(segment)) continue;
        const now = getSegmentBinding(mask(), segment.target.segmentIndex);
        if (now?.labelmapId !== labelmapId || now.labelValue !== labelValue)
          return 'retired';
      }
      return written.every(({ stores }) =>
        stores.every((store) => store.current())
      )
        ? true
        : 'retired';
    },
    restore(undo, onConflict) {
      if (!undo) for (const step of moves) step.redo();
      let changed = moves.length > 0;
      for (const write of undo ? [...written].reverse() : written) {
        const { labelmapId, stores, frame } = write;
        const pixels = livePixels(mask(), labelmapId, stores[0], frame);
        if (pixels) write.runs.bind(pixels);
        if (
          write.runs.apply(
            undo,
            false,
            onConflict && ((index) => onConflict(write, index))
          )
        )
          changed = true;
      }
      if (undo) for (const step of [...moves].reverse()) step.undo();
      return changed;
    },
  };
}
