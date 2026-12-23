import { cache, type Types } from '@cornerstonejs/core';
import type { EditItem, EditPart } from '../../stateManagement/editHistory';
import {
  segmentRow,
  type SegmentRow,
} from '../../stateManagement/segmentation/segmentRow';
import {
  getLabelmap,
  getSegmentBinding,
  moveSegmentToPrivateLabelmap,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  slicesOf,
  storedImageIds,
} from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import type { LabelmapRestoreStep } from '../../stateManagement/segmentation/labelmapModel/restoreStep';
import { labelRuns } from '../../stateManagement/segmentation/labelmapModel/segmentPixels';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/events/triggerSegmentationDataModified';
import { triggerSegmentationModified } from '../../stateManagement/segmentation/triggerSegmentationEvents';
import {
  getDynamicLabelmapDimensionGroup,
  getLabelmapPixels,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { pendingSegment, type Entry } from '../../stateManagement/records';
import type { SegmentLabelmapBindingState } from '../../types/LabelmapTypes';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import { drawnSlice, LabelmapFrame, layerVolume } from './labelmapFrame';
import { type SliceStore } from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import { EditRules } from './editRules';
import type { MaskDelta } from './maskDelta';
import type { OverwritePolicy } from './overwritePolicy';
import type { LabelmapPlan, LayerWrite } from './planLabelmapWrite';
import { VoxelRuns } from './voxelRuns';

type Pixels = Types.IVoxelManager<number>;

/** A write that skips a voxel, because an application changed it since. */
export type Conflict = (write: LayerWrite, index: number) => void;

/** A planned change that history applies, undoes and redoes as one unit. */
export type LabelmapPatch = EditPart & {
  /** Every segment that gains or loses a voxel, or moves to a new layer. */
  readonly affected: Entry[];
  /** The segments that this edit creates. */
  readonly items: readonly EditItem[];
  /** The voxels of the patch that later changes replaced. A patch without it
   * drops them from the marks that it shares with the stroke. */
  visitConflicts?(undo: boolean, visit: Conflict): void;
};

export type PatchOptions = {
  /** The time point to announce. The default is every one that changes. */
  dimensionGroupNumber?: number;
  onConflict?: Conflict;
  /** What is known about a segment that this edit creates. */
  segment?: Partial<Segment>;
  /** Voxels that a locked segment kept. */
  skippedVoxelCount?: number;
};

/** A number can be without a segment until an edit stores something there. */
const newRows = (
  targets: Iterable<Entry>,
  { segment }: PatchOptions
): SegmentRow[] =>
  [...targets]
    .filter(pendingSegment)
    .map((entry) => segmentRow(entry, segment));

/** Whether the voxels are where they were. An application can replace an image
 * or give the segment other images. The old ones may still be in the cache, but
 * nobody sees them any more. */
function inPlace(
  mask: Segmentation,
  places: readonly Pick<LayerWrite, 'labelmapId' | 'stores'>[]
) {
  const images = new Map<string, Set<string>>();
  return places.every(({ labelmapId, stores }) => {
    const layer = getLabelmap(mask, labelmapId);
    let own = images.get(labelmapId);
    if (layer && !own) images.set(labelmapId, (own = storedImageIds(layer)));
    return stores.every(
      ({ imageId, current }) =>
        current() && (!own || !imageId || own.has(imageId))
    );
  });
}

/** Find the pixels again by layer. The images decide whether they are still
 * the same, not the volume object that groups them. A volume that sorts them
 * differently cannot take indices of the old one. */
function livePixels(
  mask: Segmentation,
  labelmapId: string,
  stores: readonly SliceStore[],
  { group, size }: LabelmapFrame
): Pixels | undefined {
  const [first] = stores;
  if (first.single)
    return cache.getImage(first.imageId)?.voxelManager as Pixels;
  const layer = getLabelmap(mask, labelmapId);
  const volume = layer && layerVolume(mask, layer);
  const imageIds =
    getDynamicLabelmapDimensionGroup(volume, group)?.imageIds ??
    volume?.imageIds;
  if (
    stores.every(
      ({ imageId, offset }) => !imageId || imageIds?.[offset / size] === imageId
    )
  )
    return getLabelmapPixels(volume, group);
}

/** One event for each time point that a patch wrote. A listener sees a finished
 * step, because history has moved by then. */
function tell(
  owner: Entry,
  affected: readonly Entry[],
  slices: number[] | undefined,
  groups: Iterable<number | undefined>,
  created: boolean,
  skippedVoxelCount?: number
) {
  const { segmentationId } = owner.target;
  if (created) triggerSegmentationModified(segmentationId);
  for (const dimensionGroupNumber of groups)
    triggerSegmentationDataModified(
      segmentationId,
      slices,
      affected.length === 1 ? affected[0].target.segmentIndex : undefined,
      { dimensionGroupNumber, skippedVoxelCount }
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
  changes: MaskDelta,
  options: PatchOptions = {}
): LabelmapPatch | undefined {
  const rules = new EditRules(target, policy);
  if (
    rules.others.length ||
    rules.labelmapId !== frame.labelmapId ||
    rules.label !== changes.label ||
    !changes.matches(frame.pixels)
  )
    return;
  const stores = [...changes.slices].flatMap((slice) => frame.at(slice));
  const slices = stores
    .map((store) => drawnSlice(store, frame))
    .filter((slice) => slice !== undefined);
  const mask = () => target.parent.data() as Segmentation;
  const [row] = newRows([target], options);
  let { pixels } = frame;
  let changed = false;
  let created = false;
  // The changed slices count from the first image of the planned volume.
  let sameOrder = true;
  return {
    affected: [target],
    items: row ? [row.item] : [],
    check(undo, presence) {
      if (!inPlace(mask(), [{ labelmapId: rules.labelmapId, stores }]))
        return 'retired';
      if (presence) return true;
      if (row?.absent) {
        if (!row.free) return 'retired';
      } else {
        const now = getSegmentBinding(mask(), target.target.segmentIndex);
        if (
          now?.labelmapId !== rules.labelmapId ||
          now.labelValue !== rules.label
        )
          return 'retired';
      }
      return changes.restorable(pixels, undo) || 'superseded';
    },
    replay(undo, first) {
      created = !!row;
      if (!first) {
        const live = livePixels(mask(), rules.labelmapId, stores, frame);
        sameOrder = !!live;
        pixels = live ?? pixels;
        if (!undo) row?.insert();
        changed = changes.apply(pixels, undo, false);
        if (undo) row?.remove();
        return;
      }
      if (undo) {
        changes.apply(pixels, true, false);
        row?.remove();
        return;
      }
      row?.insert();
      try {
        changes.apply(pixels, false, true);
      } catch (error) {
        changes.revert(pixels);
        row?.remove();
        throw error;
      }
      changed = true;
    },
    announce() {
      if (changed)
        tell(
          target.parent,
          [target],
          sameOrder && slices.length ? slices : undefined,
          [options.dimensionGroupNumber],
          created
        );
    },
  };
}

export function createPatch(
  owner: Entry,
  { writes, splits, covers, affected, slices }: LabelmapPlan,
  targets: readonly Entry[],
  options: PatchOptions = {}
): LabelmapPatch {
  const moves: LabelmapRestoreStep[] = [];
  const everyone = [...new Set([...affected, ...splits])];
  const bindings = new Map<Entry, SegmentLabelmapBindingState>();
  const mask = () => owner.data() as Segmentation;
  // A segment that leaves its layer was edited on the images of that one.
  const origins: Pick<LayerWrite, 'labelmapId' | 'stores'>[] = [];
  /** Its voxels there, with the label that they get on the new layer. */
  const former = new Map<LayerWrite, Pick<Pixels, 'getAtIndex'>>();
  const rows = newRows(
    targets.filter((target) => everyone.includes(target)),
    options
  );
  const written = writes.filter(({ runs }) => !runs.empty);
  const { dimensionGroupNumber: named } = options;
  const groups = new Set(
    named === undefined && written.length
      ? written.map(({ frame }) => frame.group)
      : [named]
  );
  let changed = false;
  let created = false;
  // The changed slices count from the first image of the planned volume.
  let sameOrder = true;

  function move(segment: Entry) {
    const { segmentIndex } = segment.target;
    const { labelmapId: before, labelValue } =
      getSegmentBinding(mask(), segmentIndex) ?? {};
    moveSegmentToPrivateLabelmap(mask(), segmentIndex, {
      evenAlone: true,
      covers,
      moveStepCallback: (step) => moves.push(step),
    });
    const { labelmapId } = getSegmentBinding(mask(), segmentIndex);
    if (labelmapId === before)
      throw new Error('Could not give an overlapping segment its own layer');
    for (const write of written) {
      if (write.split !== segment) continue;
      const stores = write.slices.map(
        (slice) => write.frame.at(slice, labelmapId)[0]
      );
      if (!stores.every(Boolean))
        throw new Error('Missing labelmap for the overlapping segment');
      const { frame } = write;
      origins.push({
        labelmapId: before,
        stores: write.slices.flatMap((slice) => frame.at(slice, before)),
      });
      former.set(write, {
        getAtIndex(index) {
          const slice = Math.floor(index / frame.size);
          const at = index - slice * frame.size;
          const holds = frame.at(slice, before).some(({ pixels, offset }) => {
            return pixels.getAtIndex(offset + at) === labelValue;
          });
          return Number(holds);
        },
      });
      write.labelmapId = labelmapId;
      write.stores = stores;
      write.runs.bind(stores[0].pixels);
    }
  }

  function apply() {
    const applied: LayerWrite[] = [];
    try {
      for (const row of rows) row.insert();
      for (const segment of splits) move(segment);
      for (const write of written) {
        applied.push(write);
        write.runs.apply(false, true);
      }
    } catch (error) {
      for (const { runs } of applied.reverse()) runs.revert();
      for (const step of moves.reverse()) step.undo();
      for (const row of rows) if (!row.absent) row.remove();
      throw error;
    }
    created = rows.length > 0;
    for (const segment of everyone)
      bindings.set(segment, {
        ...getSegmentBinding(mask(), segment.target.segmentIndex),
      });
    changed = written.length > 0 || moves.length > 0;
  }

  /** Every write or none, also when a later layer fails. */
  function restore(undo: boolean) {
    created = rows.length > 0;
    changed = moves.length > 0;
    sameOrder = true;
    const back: (() => unknown)[] = [];
    const run = (forward: () => unknown, reverse: () => unknown) => {
      back.push(reverse);
      return forward();
    };
    try {
      if (!undo) {
        for (const row of rows) run(row.insert, row.remove);
        for (const step of moves) run(step.redo, step.undo);
      }
      for (const write of undo ? [...written].reverse() : written) {
        const { labelmapId, stores, frame, runs } = write;
        const pixels = livePixels(mask(), labelmapId, stores, frame);
        if (pixels) runs.bind(pixels);
        else sameOrder = false;
        const replay = () =>
          runs.apply(
            undo,
            false,
            options.onConflict && ((index) => options.onConflict(write, index))
          );
        if (run(replay, () => runs.apply(!undo))) changed = true;
      }
      if (undo) {
        for (const step of [...moves].reverse()) run(step.undo, step.redo);
        for (const row of rows) run(row.remove, row.insert);
      }
    } catch (error) {
      for (const reverse of back.reverse()) reverse();
      throw error;
    }
  }

  return {
    affected: everyone,
    items: rows.map((row) => row.item),
    check(undo, presence) {
      if (!inPlace(mask(), [...written, ...origins])) return 'retired';
      if (presence) return true;
      const absent = rows.filter((row) => row.absent);
      if (!absent.every((row) => row.free)) return 'retired';
      for (const step of undo ? [...moves].reverse() : moves) {
        const result = step.canRestore?.(undo) ?? true;
        if (result !== true) return result;
      }
      for (const [segment, { labelmapId, labelValue }] of bindings) {
        // The step of a move checks its own binding in both directions.
        if (splits.has(segment)) continue;
        if (absent.some((row) => row.item.entry === segment)) continue;
        const now = getSegmentBinding(mask(), segment.target.segmentIndex);
        if (now?.labelmapId !== labelmapId || now.labelValue !== labelValue)
          return 'retired';
      }
      // Nobody sees a move, so it is no reason to take a press. Redo finds the
      // voxels on the old layer, because the move comes back first.
      const moved = ({ split, labelmapId }: LayerWrite) =>
        getSegmentBinding(mask(), split?.target.segmentIndex)?.labelmapId ===
        labelmapId;
      return (
        written.some((write) =>
          write.runs.restorable(
            undo,
            undo || moved(write) ? undefined : former.get(write)
          )
        ) || 'superseded'
      );
    },
    replay(undo, first) {
      if (first && !undo) apply();
      else restore(undo);
    },
    announce(_undo, first) {
      if (changed)
        tell(
          owner,
          everyone,
          sameOrder ? slices : undefined,
          groups,
          created,
          first ? options.skippedVoxelCount : undefined
        );
    },
    visitConflicts(undo, visit) {
      for (const write of written)
        write.runs.forEachConflict(undo, (index) => visit(write, index));
    },
  };
}

/**
 * Erase all voxels of a segment, in every phase and on every image. Undefined
 * when a part of its storage is not there.
 */
export function planClear(entry: Entry): LabelmapPlan | undefined {
  const mask = entry.parent.data() as Segmentation;
  const binding = getSegmentBinding(mask, entry.target.segmentIndex);
  const layer = binding && getLabelmap(mask, binding.labelmapId);
  const slices = layer && slicesOf(layer);
  if (!slices) return;
  const { labelmapId, labelValue } = binding;
  const writes = new Map<Pixels, LayerWrite>();
  for (const { stores, group } of slices.values()) {
    for (const store of stores) {
      const { pixels, imageId, volume, offset } = store;
      let write = writes.get(pixels);
      if (!write) {
        const runs = new VoxelRuns(pixels);
        const stored = labelRuns(pixels, labelValue);
        for (let n = 0; n < stored.length; n += 2)
          runs.addRun(stored[n], stored[n + 1], labelValue, 0);
        const frame = new LabelmapFrame(
          mask,
          labelmapId,
          pixels,
          { volume, imageId },
          group
        );
        write = { frame, labelmapId, runs, stores: [], slices: [] };
        writes.set(pixels, write);
      }
      write.stores.push(store);
      write.slices.push(offset / write.frame.size);
    }
  }
  const changed = [...writes.values()].filter(({ runs }) => !runs.empty);
  return {
    writes: changed,
    splits: new Set(),
    covers: [],
    affected: new Set([entry]),
    empty: !changed.length,
    held: false,
    records: [],
    valid: () => true,
  };
}
