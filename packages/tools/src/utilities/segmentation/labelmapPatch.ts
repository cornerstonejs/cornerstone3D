import { cache, type Types } from '@cornerstonejs/core';
import type { EditPart, EditStep } from '../../stateManagement/editHistory';
import {
  insertSegment,
  prepareSelectedSegment,
  takeSegment,
} from '../../stateManagement/segmentation/addSegment';
import {
  getLabelmap,
  getSegmentBinding,
  moveSegmentToPrivateLabelmap,
  setSegmentBinding,
} from '../../stateManagement/segmentation/labelmapModel';
import type { LabelmapRestoreStep } from '../../stateManagement/segmentation/labelmapModel/restoreStep';
import { holdsVoxels } from '../../stateManagement/segmentation/labelmapModel/segmentPixels';
import { triggerSegmentationDataModified } from '../../stateManagement/segmentation/events/triggerSegmentationDataModified';
import { triggerSegmentationModified } from '../../stateManagement/segmentation/triggerSegmentationEvents';
import {
  getDynamicLabelmapDimensionGroup,
  getLabelmapPixels,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import {
  attach,
  keepPlace,
  pendingSegment,
  withdraw,
  type Entry,
} from '../../stateManagement/records';
import type { SegmentLabelmapBindingState } from '../../types/LabelmapTypes';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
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

/** A planned change that history applies, undoes and redoes as one unit. */
export type LabelmapPatch = EditPart & {
  /** Every segment that gains or loses a voxel, or moves to a new layer. */
  readonly affected: Entry[];
  /** The segment that this first edit of a selected index creates. */
  readonly item?: EditStep['item'];
  /** The voxels of the patch that later changes replaced. A patch without it
   * drops them from the marks that it shares with the stroke. */
  visitConflicts?(undo: boolean, visit: Conflict): void;
};

type Options = {
  dimensionGroupNumber?: number;
  onConflict?: Conflict;
  /** Undo shows the marks again as a proposal, which needs its segment. */
  reopens?: boolean;
};

/**
 * An index can be selected before there is a segment. The first edit that
 * changes a voxel creates it, so Undo takes the row back as well. It stays
 * while something else uses it: voxels or contours that came without a step,
 * or a proposal that Undo opens again after another index was selected.
 */
function firstRow(targets: readonly Entry[], { reopens }: Options) {
  const entry = targets.find(pendingSegment);
  if (!entry) return;
  const { parent } = entry;
  const { segmentIndex } = entry.target;
  const mask = () => parent.data() as Segmentation;
  let finish: ReturnType<typeof prepareSelectedSegment>;
  let home: SegmentLabelmapBindingState;
  let record: Segment;
  let stays = false;
  return {
    item: { entry, added: true, stays: () => stays },
    /** Bind the segment before the first write. */
    begin() {
      finish = prepareSelectedSegment(entry, false);
      home = { ...getSegmentBinding(mask(), segmentIndex) };
    },
    end(changed: boolean) {
      finish(changed);
      if (changed) keepPlace(entry);
    },
    /** Redo needs the label that its voxels were stored with. */
    get free() {
      const layer = getLabelmap(mask(), home.labelmapId);
      const occupant = layer?.labelToSegmentIndex?.[home.labelValue];
      return !!layer && (occupant ?? segmentIndex) === segmentIndex;
    },
    get absent() {
      return !!record && !stays;
    },
    undo() {
      const data = mask();
      stays =
        entry.children.size > 0 ||
        (!!reopens && data.activeSegmentIndex !== segmentIndex) ||
        holdsVoxels(data, segmentIndex);
      record = data.segments[segmentIndex];
      if (stays) return;
      takeSegment(data, segmentIndex);
      withdraw(entry);
      parent.revision++;
    },
    redo() {
      if (!stays) {
        setSegmentBinding(mask(), segmentIndex, { ...home });
        insertSegment(mask(), record);
        attach(entry);
        parent.revision++;
      }
      stays = false;
      record = undefined;
    },
  };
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

/** One event for everything that a patch wrote. A listener sees a finished
 * step, because history has moved by then. */
function tell(
  owner: Entry,
  affected: readonly Entry[],
  slices: number[] | undefined,
  { dimensionGroupNumber }: Options,
  created: boolean
) {
  const { segmentationId } = owner.target;
  if (created) triggerSegmentationModified(segmentationId);
  triggerSegmentationDataModified(
    segmentationId,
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
  changes: MaskDelta,
  options: Options = {}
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
  const row = firstRow([target], options);
  let { pixels } = frame;
  let changed = false;
  let created = false;
  // The changed slices count from the first image of the planned volume.
  let sameOrder = true;
  return {
    affected: [target],
    item: row?.item,
    check(undo, presence) {
      if (!stores.every((store) => store.current())) return 'retired';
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
        if (!undo) row?.redo();
        changed = changes.apply(pixels, undo, false);
        if (undo) row?.undo();
        return;
      }
      if (undo) {
        changes.apply(pixels, true, false);
        row?.undo();
        return;
      }
      row?.begin();
      try {
        changes.apply(pixels, false, true);
      } catch (error) {
        row?.end(false);
        throw error;
      }
      row?.end(true);
      changed = true;
    },
    announce() {
      if (changed)
        tell(
          target.parent,
          [target],
          sameOrder ? slices : undefined,
          options,
          created
        );
    },
  };
}

export function createPatch(
  owner: Entry,
  { writes, splits, affected, slices }: LabelmapPlan,
  targets: readonly Entry[],
  options: Options = {}
): LabelmapPatch {
  const moves: LabelmapRestoreStep[] = [];
  const everyone = [...new Set([...affected, ...splits])];
  const bindings = new Map<Entry, SegmentLabelmapBindingState>();
  const mask = () => owner.data() as Segmentation;
  const row = firstRow(targets, options);
  const written = writes.filter(({ runs }) => !runs.empty);
  let changed = false;
  let created = false;
  // The changed slices count from the first image of the planned volume.
  let sameOrder = true;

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

  function apply() {
    row?.begin();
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
      row?.end(false);
      throw error;
    }
    for (const step of moves) step.commit?.();
    row?.end(true);
    created = !!row;
    for (const segment of everyone)
      bindings.set(segment, {
        ...getSegmentBinding(mask(), segment.target.segmentIndex),
      });
    changed = written.length > 0 || moves.length > 0;
  }

  /** Every write or none, also when a later layer fails. */
  function restore(undo: boolean) {
    created = !!row;
    changed = moves.length > 0;
    sameOrder = true;
    const back: (() => unknown)[] = [];
    const run = (forward: () => unknown, reverse: () => unknown) => {
      back.push(reverse);
      return forward();
    };
    try {
      if (!undo) {
        if (row) run(row.redo, row.undo);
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
        if (row) run(row.undo, row.redo);
      }
    } catch (error) {
      for (const reverse of back.reverse()) reverse();
      throw error;
    }
  }

  return {
    affected: everyone,
    item: row?.item,
    check(undo, presence) {
      const current = written.every(({ stores }) =>
        stores.every((store) => store.current())
      );
      if (!current) return 'retired';
      if (presence) return true;
      if (row?.absent && !row.free) return 'retired';
      for (const step of undo ? [...moves].reverse() : moves) {
        const result = step.canRestore?.(undo) ?? true;
        if (result !== true) return result;
      }
      for (const [segment, { labelmapId, labelValue }] of bindings) {
        // The step of a move checks its own binding in both directions.
        if (splits.has(segment)) continue;
        if (row?.absent && segment === row.item.entry) continue;
        const now = getSegmentBinding(mask(), segment.target.segmentIndex);
        if (now?.labelmapId !== labelmapId || now.labelValue !== labelValue)
          return 'retired';
      }
      return moves.length || written.some(({ runs }) => runs.restorable(undo))
        ? true
        : 'superseded';
    },
    replay(undo, first) {
      if (first && !undo) apply();
      else restore(undo);
    },
    announce() {
      if (changed)
        tell(owner, everyone, sameOrder ? slices : undefined, options, created);
    },
    visitConflicts(undo, visit) {
      for (const write of written)
        write.runs.forEachConflict(undo, (index) => visit(write, index));
    },
  };
}
