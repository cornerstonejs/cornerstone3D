import { outsideBatch } from '../../stateManagement/batchScope';
import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  capturePreviewSession,
  coverProposal,
  hasSession,
  LabelmapDraft,
  type DirectMarks,
} from '../../display/draft';
import { check } from '../../display/evaluation';
import type { SegmentTarget } from '../../display/types';
import {
  editEntry,
  guardMemo,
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
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { labelmapFrameGroup } from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import {
  getIrregularLabelmapFrames,
  getReferencedImageIdForImageIndex,
} from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { captureRevision } from '../captureRevision';
import getOrCreateSegmentationVolume from './getOrCreateSegmentationVolume';
import { GridMismatch, LabelmapFrame } from './labelmapFrame';
import { announcePatch, createPatch } from './labelmapPatch';
import {
  resolveOverwritePolicy,
  type OverwriteMode,
  type OverwritePolicy,
} from './overwritePolicy';
import {
  planInTurns,
  planLabelmapWrite,
  type FrameEdits,
  type LabelmapEdit,
  type LabelmapPlan,
} from './planLabelmapWrite';

export type LabelmapEditOptions = {
  viewport?: Types.IViewport;
  /** The time point. The default is the one that the viewport shows. */
  dimensionGroupNumber?: number;
  overwriteMode?: OverwriteMode;
  recordHistory?: boolean;
  preview?: boolean;
  /** Clears every segment under the marks, so each one must be editable. */
  everySegment?: boolean;
  /** The grid that a tool already resolved for its pane. */
  volume?: Types.IImageVolume;
  /** Edit one image, for a stack without a volume. */
  singleImage?: { id: string; volume?: Types.IImageVolume };
};

/** Marks for one segment. The first target and the policy of the action are
 * the defaults. */
export type EditMarks = Omit<LabelmapEdit, 'target' | 'policy'> &
  Partial<Pick<LabelmapEdit, 'target' | 'policy'>>;

export type OpenLabelmapEdit = NonNullable<ReturnType<typeof openLabelmapEdit>>;

/**
 * Bind the targets, the time point and the overwrite policy of one action.
 * This is the only way to write a labelmap from outside a draft. A worker
 * can keep the result across an await: `current` and every publication check
 * the targets, their access and their storage again.
 */
export function openLabelmapEdit(
  targets: readonly Entry[],
  options: LabelmapEditOptions = {}
) {
  outsideBatch();
  const {
    viewport,
    recordHistory = false,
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
  const policy = resolveOverwritePolicy(owner, viewport, options.overwriteMode);
  const imageId = singleImage?.id;
  const image = imageId ? cache.getImage(imageId) : undefined;
  const volume = singleImage
    ? singleImage.volume
    : (options.volume ??
      getOrCreateSegmentationVolume(segmentationId, segmentIndex));
  const layer = resolveLabelmapForSegment(mask, segmentIndex);
  const images = getIrregularLabelmapFrames(layer) ?? layer;
  const imageIndex = images?.imageIds?.indexOf(imageId) ?? -1;
  if (imageId ? !image || imageIndex < 0 : !volume) {
    refuse('noTarget');
    return;
  }
  const groupNow = () =>
    getDynamicLabelmapDimensionGroup(volume, requestedGroup ?? viewport);
  const phase = groupNow();
  if (isDynamicLabelmapVolume(volume) ? !phase : requestedGroup !== undefined) {
    refuse('scope');
    return;
  }
  const dimensionGroupNumber =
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
  const bindingOf = ({ target }: Entry) =>
    bindingForEdit(owner.data() as Segmentation, target.segmentIndex);
  const { labelmapId, labelValue: label } = bindingOf(entry);
  const bindings = targets.map(bindingOf);
  const frame = new LabelmapFrame(
    mask,
    labelmapId,
    pixels,
    { volume, imageId, viewport },
    dimensionGroupNumber
  );
  if (
    targets.some(
      (target, i) =>
        target !== entry && !frame.sharesGrid(bindings[i].labelmapId)
    )
  ) {
    refuse('representation');
    return;
  }
  // An explicit time point does not follow the one that the pane shows.
  const revisions = targets.map(({ target }) =>
    captureRevision(target, requestedGroup === undefined ? viewport : undefined)
  );
  const current = () => revisions.every((unchanged) => unchanged());
  const samePreview =
    preview && capturePreviewSession(owner, dimensionGroupNumber);
  function writable() {
    if (
      !current() ||
      (samePreview && !samePreview()) ||
      (volume && cache.getVolume(volume.volumeId) !== volume) ||
      (imageId && cache.getImage(imageId) !== image) ||
      groupNow()?.dimensionGroupNumber !== phase?.dimensionGroupNumber ||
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
  let direct: DirectMarks[];
  const groups = (edits: readonly EditMarks[]): FrameEdits[] => {
    locked = false;
    direct = [];
    const open = !preview && hasSession(owner, dimensionGroupNumber);
    return [
      {
        frame,
        edits: edits.map((edit) => {
          const item: LabelmapEdit = {
            target: entry,
            policy,
            onBlocked() {
              locked = true;
            },
            ...edit,
          };
          if (!open) return item;
          const marks = new Map<number, boolean>();
          direct.push({ target: item.target, policy: item.policy, marks });
          item.onMark = (index, inside) => marks.set(index, inside);
          return item;
        }),
      },
    ];
  };

  /** Store a plan as one history step, and announce it once. */
  function store(plan: LabelmapPlan) {
    const stored = !plan.empty;
    const patch = stored ? createPatch(owner, plan, targets) : undefined;
    patch?.commit();
    // An open proposal gives up the voxels that this newer edit decides.
    const cover = coverProposal(owner, frame, direct, stored);
    if (!patch) return !!cover;
    const replayCover = typeof cover === 'function' ? cover : undefined;
    if (recordHistory)
      utilities.HistoryMemo.DefaultHistoryMemo.push(
        guardMemo(
          {
            id: utilities.uuidv4(),
            operationType: 'labelmap',
            canRestore: (undo) => patch.canRestore(undo),
            restoreMemo(undo = true) {
              const changed = patch.restore(undo);
              replayCover?.(undo);
              if (changed) announcePatch(owner, patch, dimensionGroupNumber);
            },
          },
          patch.affected
        )
      );
    announcePatch(owner, patch, dimensionGroupNumber);
    return true;
  }

  /** Show a plan as one pending action. Accept plans the same marks again
   * with the policy of this edit, so it stores what the preview shows. */
  function show(plan: LabelmapPlan, edits: readonly EditMarks[]) {
    return LabelmapDraft.show(
      plan.records.flatMap((record, n) => {
        if (!record?.changes.size) return [];
        const { changes, displaced, stores } = record;
        return {
          changes,
          options: {
            target: (edits[n].target ?? entry).target,
            pixels: stores[0].pixels,
            viewport,
            policy,
            displaced,
            stores,
            volumeId: imageId ? undefined : stores[0].volume.volumeId,
            imageId,
          },
        };
      }),
      viewport
    );
  }

  function publish(edits: readonly EditMarks[], prepared?: LabelmapPlan) {
    if (!writable()) return false;
    try {
      // A proposal can also open while a large result is being planned.
      const plan =
        prepared?.valid() &&
        (preview || !hasSession(owner, dimensionGroupNumber))
          ? prepared
          : planLabelmapWrite(groups(edits), preview);
      const done = preview ? show(plan, edits) : store(plan);
      // Protected neighbors can leave a part of a result out, or all of it.
      if (!done && locked && plan.empty) return refuse('locked');
      // A user's corrections are never replaced by a newer prediction.
      if (!done && preview && !plan.empty) return refuse('maskPending');
      return done;
    } catch (error) {
      if (error instanceof GridMismatch) return refuse('representation');
      throw error;
    }
  }

  return {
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
    /** Plan and publish now. */
    commit: (edits: readonly EditMarks[]) => publish(edits),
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
