import { outsideBatch } from '../../stateManagement/batchScope';
import { cache, type Types } from '@cornerstonejs/core';
import { capturePreviewSession, LabelmapDraft } from '../../display/draft';
import { check } from '../../display/evaluation';
import {
  directMarks,
  hasSession,
  type DirectMarks,
} from '../../display/proposals';
import type { SegmentTarget } from '../../display/types';
import {
  editEntry,
  checkWrite,
  isCurrent,
  rejectChange,
  type Entry,
} from '../../stateManagement/records';
import {
  bindingForEdit,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import type { StorageChange } from '../../stateManagement/editHistory';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { labelmapFrameGroup } from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import {
  getIrregularLabelmapFrames,
  getReferencedImageIdForImageIndex,
} from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { captureRevision } from '../captureRevision';
import {
  EditGrids,
  marksIn,
  regionOf,
  UnknownTimePoint,
  type EditRegion,
} from './editGrid';
import type { SegmentGrid } from './editRegions';
import getOrCreateSegmentationVolume from './getOrCreateSegmentationVolume';
import { GridMismatch, LabelmapFrame } from './labelmapFrame';
import { resolveOverwritePolicy, type OverwriteMode } from './overwritePolicy';
import {
  planInTurns,
  planLabelmapWrite,
  type FrameEdits,
  type LabelmapEdit,
  type LabelmapPlan,
} from './planLabelmapWrite';
import { makePlace, separateLayers } from './separateLayers';
import { storePlan, type AlongWithPlan } from './storePlan';

export type LabelmapEditOptions = {
  viewport?: Types.IViewport;
  /** The time point. The default is the one that the viewport shows. */
  dimensionGroupNumber?: number;
  overwriteMode?: OverwriteMode;
  preview?: boolean;
  /** Clears every segment under the marks, so each one must be editable. */
  everySegment?: boolean;
  /** The grid that a tool already resolved for its pane. */
  volume?: Types.IImageVolume;
  /** Edit one image, for a stack without a volume. */
  singleImage?: { id: string; volume?: Types.IImageVolume };
  /** The voxels of each input of an application. An input without one is about
   * the whole mask at this time point. Then no tool chose a grid. */
  grids?: readonly (SegmentGrid | undefined)[];
};

/** Marks for one segment. The first target and the policy of the action are
 * the defaults. */
export type EditMarks = Omit<LabelmapEdit, 'target' | 'policy'> &
  Partial<Pick<LabelmapEdit, 'target' | 'policy'>> & {
    /** The voxels that the slices of the marks stand for. */
    region?: EditRegion;
  };

export type OpenLabelmapEdit = NonNullable<ReturnType<typeof openLabelmapEdit>>;

/**
 * Bind the targets, the time point and the overwrite policy of one action.
 * This is the only way to write a labelmap from outside a draft. A worker
 * can keep the result across an await: `current` and every publication check
 * the targets, their access and their storage again. Every publication is one
 * step in history. A caller that makes one action of several edits records
 * them as a group.
 */
export function openLabelmapEdit(
  targets: readonly Entry[],
  options: LabelmapEditOptions = {}
) {
  outsideBatch();
  const {
    viewport,
    preview = false,
    everySegment = false,
    dimensionGroupNumber: requestedGroup,
    singleImage,
  } = options;
  const [entry] = targets;
  const owner = entry?.parent;
  const { segmentationId, segmentIndex } = entry?.target ?? {};
  const refuse = (
    reason: Parameters<typeof rejectChange>[0],
    target = entry?.target
  ) => rejectChange(reason, target, viewport);

  function allowed() {
    for (const target of targets) {
      const result = viewport
        ? check(viewport, 'paint', target.target)
        : checkWrite(target);
      if ('reason' in result) return refuse(result.reason, target.target);
    }
    if (everySegment) {
      const all = checkWrite(owner, true);
      if ('reason' in all) return refuse(all.reason);
    }
    return true;
  }
  for (const target of targets) {
    if (isCurrent(target)) continue;
    refuse('noTarget', target?.target);
    return;
  }
  if (!owner) {
    refuse('noTarget');
    return;
  }
  if (!allowed()) return;
  const mask = owner.data() as Segmentation;
  if (mask.sourceRepresentation && mask.sourceRepresentation !== 'Labelmap') {
    refuse('representation');
    return;
  }
  try {
    targets.forEach(makePlace);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    refuse('representation');
    return;
  }
  const policy = resolveOverwritePolicy(owner, viewport, options.overwriteMode);
  const bindingOf = ({ target }: Entry) =>
    bindingForEdit(owner.data() as Segmentation, target.segmentIndex);
  const bindings = targets.map(bindingOf);

  /** A tool works on the grid of the segment, or on one image that it chose. */
  function ownRegion(): EditRegion | undefined {
    const imageId = singleImage?.id;
    const image = imageId ? cache.getImage(imageId) : undefined;
    const volume = singleImage
      ? singleImage.volume
      : (options.volume ??
        getOrCreateSegmentationVolume(segmentationId, segmentIndex));
    const layer = resolveLabelmapForSegment(mask, segmentIndex);
    const images = getIrregularLabelmapFrames(layer) ?? layer;
    const imageIndex = images?.imageIds?.indexOf(imageId) ?? -1;
    if (imageId ? !image || imageIndex < 0 : !volume) return;
    const phase = getDynamicLabelmapDimensionGroup(
      volume,
      requestedGroup ?? viewport
    );
    if (isDynamicLabelmapVolume(volume) ? !phase : requestedGroup !== undefined)
      throw new UnknownTimePoint();
    const group =
      phase?.dimensionGroupNumber ??
      (imageId &&
        labelmapFrameGroup(
          images,
          getReferencedImageIdForImageIndex(images, imageIndex)
        )) ??
      undefined;
    const pixels = (image?.voxelManager ??
      phase?.voxelManager ??
      volume.voxelManager) as Types.IVoxelManager<number>;
    const frame = new LabelmapFrame(
      mask,
      bindings[0].labelmapId,
      pixels,
      { volume, imageId, viewport },
      group
    );
    return regionOf(frame);
  }

  let regions: EditRegion[];
  try {
    if (options.grids) {
      const grids = new EditGrids(
        mask,
        bindings.map(({ labelmapId }) => labelmapId),
        { viewport, dimensionGroupNumber: requestedGroup }
      );
      let whole: EditRegion;
      regions = options.grids.map((grid) =>
        grid ? grids.find(grid) : (whole ??= grids.whole())
      );
    } else regions = [ownRegion()];
  } catch (error) {
    if (!(error instanceof UnknownTimePoint)) throw error;
    refuse('scope');
    return;
  }
  if (!regions.every(Boolean)) {
    refuse('noTarget');
    return;
  }
  const [region] = regions;
  const { group: dimensionGroupNumber } = region;
  if (regions.some(({ group }) => group !== dimensionGroupNumber))
    throw new RangeError('A grouped edit belongs to one time point');
  const [{ frame }] = region.slices;
  const { pixels, volume } = frame;
  const { labelValue: label } = bindings[0];
  const frames = new Set(
    regions.flatMap(({ slices }) => slices.map((slice) => slice.frame))
  );
  // An explicit time point does not follow the one that the pane shows.
  const followsPane = requestedGroup === undefined;
  const revisions = targets.map(({ target }) =>
    captureRevision(target, followsPane ? viewport : undefined)
  );
  const current = () => revisions.every((unchanged) => unchanged());
  const samePreview =
    preview && capturePreviewSession(owner, dimensionGroupNumber);
  function writable() {
    if (
      !current() ||
      (samePreview && !samePreview()) ||
      ![...frames].every((item) => item.current()) ||
      (followsPane &&
        !options.grids &&
        isDynamicLabelmapVolume(volume) &&
        getDynamicLabelmapDimensionGroup(volume, viewport)
          ?.dimensionGroupNumber !== dimensionGroupNumber) ||
      !targets.every((target, i) => {
        const now = bindingOf(target);
        return (
          now?.labelmapId === bindings[i].labelmapId &&
          now.labelValue === bindings[i].labelValue
        );
      })
    )
      return refuse('changedWhileRunning');
    return allowed();
  }

  let locked = false;
  let missing = false;
  let direct: Map<LabelmapFrame, DirectMarks[]>;
  const groups = (edits: readonly EditMarks[]): FrameEdits[] => {
    locked = missing = false;
    direct = new Map();
    const open = !preview && hasSession(owner, dimensionGroupNumber);
    const byFrame = new Map<LabelmapFrame, LabelmapEdit[]>();
    for (const { region: place = region, ...edit } of edits) {
      for (const item of new Set(place.slices.map((slice) => slice.frame))) {
        const marks = marksIn(item, place, edit.marks);
        if (!marks) continue;
        const planned: LabelmapEdit = {
          target: entry,
          policy,
          onBlocked() {
            locked = true;
          },
          onMissing() {
            missing = true;
          },
          ...edit,
          marks,
        };
        byFrame.set(item, [...(byFrame.get(item) ?? []), planned]);
        if (open)
          direct.set(item, [...(direct.get(item) ?? []), directMarks(planned)]);
      }
    }
    return Array.from(byFrame, ([item, list]) => ({
      frame: item,
      edits: list,
    }));
  };

  /** Show a plan as one pending action. Accept plans the same marks again
   * with the policy of this edit, so it stores what the preview shows. */
  function show(edits: readonly EditMarks[], planned: LabelmapPlan) {
    let plan = planned;
    let storage: StorageChange[] = [];
    let list = groups(edits);
    if (plan.splits.size) {
      // The marks are drawn where a segment is stored, so it moves first.
      storage = separateLayers(plan.splits, plan.covers);
      try {
        list = groups(edits);
        plan = planLabelmapWrite(list, true);
      } catch (error) {
        for (const { part } of storage.reverse()) part.replay(true);
        throw error;
      }
    }
    const items = list.flatMap((group) => group.edits);
    return LabelmapDraft.show(
      plan.records
        .filter(({ changes }) => changes.size)
        .map(({ edit, store, changes }) => ({
          changes,
          options: {
            target: items[edit].target.target as SegmentTarget,
            entry: items[edit].target,
            pixels: store.pixels,
            viewport,
            policy,
            volumeId: store.single ? undefined : store.volume.volumeId,
            imageId: store.single ? store.imageId : undefined,
          },
        })),
      viewport,
      storage
    );
  }

  function publish(
    edits: readonly EditMarks[],
    prepared?: LabelmapPlan,
    along?: AlongWithPlan
  ) {
    if (!writable()) return false;
    try {
      // A proposal can also open while a large result is being planned.
      const plan =
        prepared?.valid() &&
        (preview || !hasSession(owner, dimensionGroupNumber))
          ? prepared
          : planLabelmapWrite(groups(edits), preview);
      // Another phase can have the slice. Its voxels say nothing about this one.
      if (missing && options.grids) return refuse('imageUnavailable');
      if (
        !preview &&
        storePlan(plan, targets, direct, { dimensionGroupNumber, along })
      )
        return true;
      // Protected neighbors can leave a part of a result out, or all of it.
      if (plan.empty) return locked && refuse('locked');
      // A user's corrections are never replaced by a newer prediction.
      return LabelmapDraft.canShow(owner, dimensionGroupNumber, viewport)
        ? show(edits, plan)
        : refuse('maskPending');
    } catch (error) {
      if (error instanceof GridMismatch) return refuse('representation');
      throw error;
    }
  }

  return {
    regions,
    volume,
    pixels,
    label,
    entry,
    targets,
    bindings,
    viewport,
    frame,
    dimensionGroupNumber,
    current,
    /** Plan and publish now, in one step with `along`. */
    commit: (edits: readonly EditMarks[], along?: AlongWithPlan) =>
      publish(edits, undefined, along),
    /** Plan a large result without blocking the page. Call the returned
     * function after comparing the stored voxels again. */
    async prepare(edits: readonly EditMarks[], signal: AbortSignal) {
      let plan: LabelmapPlan | undefined;
      try {
        plan = await planInTurns(groups(edits), preview, signal);
      } catch (error) {
        // The publication reports a storage problem with its reason.
        if (!(error instanceof GridMismatch)) throw error;
      }
      return () => publish(edits, plan);
    },
  };
}

/** The editor for one segment that tools and utilities address by its IDs.
 * A selected index can still be without a segment before its first stroke. */
export function volumeEdit(
  target: SegmentTarget,
  options: LabelmapEditOptions = {}
) {
  return openLabelmapEdit([editEntry(target)], options);
}
