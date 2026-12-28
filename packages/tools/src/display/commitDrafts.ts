import type { Types } from '@cornerstonejs/core';
import type { Marks } from '../utilities/segmentation/editRegions';
import {
  FrameLink,
  GridMismatch,
  LabelmapFrame,
} from '../utilities/segmentation/labelmapFrame';
import {
  createPatch,
  patchFromMask,
  type Conflict,
  type LabelmapPatch,
} from '../utilities/segmentation/labelmapPatch';
import {
  planLabelmapWrite,
  type FrameEdits,
  type LabelmapEdit,
} from '../utilities/segmentation/planLabelmapWrite';
import { storePlan } from '../utilities/segmentation/storePlan';
import type { Segmentation } from '../types/SegmentationStateTypes';
import type { LabelmapDraft } from './draft';
import { previewChange } from './previewChange';
import { directMarks, hasSession, type DirectMarks } from './proposals';
import { performEdit, type EditPart } from '../stateManagement/editHistory';
import {
  checkWrite,
  displayChanged,
  rejectChange,
} from '../stateManagement/records';

/** A draft with the frame that plans its marks. */
type Placed = { draft: LabelmapDraft; frame: LabelmapFrame; link: FrameLink };

function place(drafts: readonly LabelmapDraft[]): Placed[] {
  const placed = new Map<LabelmapDraft, Placed>();
  const frames: LabelmapFrame[] = [];
  // A volume holds the frames of single images, and the slices of a smaller
  // one, never the other way round.
  const depthOf = ({ place: { imageId }, pixels }: LabelmapDraft) =>
    imageId ? 0 : pixels.dimensions[2];
  const wide = [...drafts].sort((a, b) => depthOf(b) - depthOf(a));
  for (const draft of wide) {
    let link: FrameLink;
    let frame = frames.find((item) => {
      link = item.linkTo(draft.place);
      return (
        link &&
        [...draft.slices].every((slice) => link.inFrame(slice) !== undefined)
      );
    });
    if (!frame) {
      const { viewport } = draft.options;
      const { imageId, volume } = draft.place;
      frame = new LabelmapFrame(
        draft.entry.parent.data() as Segmentation,
        draft.labelmapId,
        draft.pixels,
        { volume, imageId, viewport },
        draft.group
      );
      frames.push(frame);
      link = new FrameLink(frame.size);
    }
    placed.set(draft, { draft, frame, link });
  }
  return drafts.map((draft) => placed.get(draft));
}

/** The marks of a stroke in the frame, one slice at a time. */
function marksOf({ draft, frame: { size }, link }: Placed): Marks {
  return {
    slices: new Set(Array.from(draft.slices, (slice) => link.inFrame(slice))),
    visit(slice, { paint, erase }) {
      const from = link.outside(slice) * size;
      draft.forEachMark(
        (index, paints) => (paints ? paint : erase)(index - from),
        from,
        from + size
      );
    },
  };
}

/** The strokes run again in order through the planner of a direct edit, each
 * with the policy it started with. So a later stroke wins a voxel, a put-back
 * voxel is no mark, and all segments that lose voxels are part of the plan. */
function planDrafts(
  placed: readonly Placed[],
  onBlocked: (draft: LabelmapDraft, index: number) => void,
  onEdit?: (frame: LabelmapFrame, edit: LabelmapEdit) => void
) {
  const frames = new Map<LabelmapFrame, FrameEdits>();
  for (const item of placed) {
    const { draft, frame, link } = item;
    let edits = frames.get(frame);
    if (!edits) frames.set(frame, (edits = { frame, edits: [] }));
    const edit: LabelmapEdit = {
      target: draft.entry,
      policy: draft.policy,
      scope: draft.scope,
      marks: marksOf(item),
      onBlocked: (index) => onBlocked(draft, link.voxelOutside(index)),
    };
    onEdit?.(frame, edit);
    edits.edits.push(edit);
  }
  return planLabelmapWrite([...frames.values()]);
}

/**
 * Store a finished gesture as one step. Nobody has seen a proposal, so Undo
 * goes back to the state before the gesture. Whatever happens, the marks have
 * no further use.
 */
export function storeGesture(
  drafts: readonly LabelmapDraft[],
  viewport?: Types.IViewport
): boolean {
  const [{ entry, options }] = drafts;
  const { parent: owner, target } = entry;
  const direct = new Map<LabelmapFrame, DirectMarks[]>();
  let reason: Parameters<typeof rejectChange>[0];
  let stored = false;
  const onEdit = (frame: LabelmapFrame, edit: LabelmapEdit) => {
    if (hasSession(owner, frame.group))
      direct.set(frame, [...(direct.get(frame) ?? []), directMarks(edit)]);
  };
  try {
    for (const draft of drafts) draft.returnLayer();
    const access = checkWrite(entry);
    if (!drafts.every((draft) => draft.follow()))
      reason = 'changedWhileRunning';
    else if ('reason' in access) ({ reason } = access);
    else {
      const plan = planDrafts(
        place(drafts),
        () => {
          reason = 'locked';
        },
        onEdit
      );
      for (const draft of drafts) draft.discard();
      stored = storePlan(plan, [entry], direct);
    }
  } catch (error) {
    if (!(error instanceof GridMismatch)) throw error;
    reason = 'representation';
  } finally {
    for (const draft of drafts) draft.discard();
    if (!stored) displayChanged(undefined, target);
  }
  return stored || (!!reason && rejectChange(reason, options.target, viewport));
}

/** Store everything that the preview shows, as one decision. */
export function acceptDrafts(
  group: readonly LabelmapDraft[],
  initiator?: Types.IViewport
) {
  const drafts = [...group].sort((a, b) => (a.above(b) ? 1 : -1));
  for (const draft of drafts) {
    const { target } = draft.options;
    const viewport = initiator ?? draft.options.viewport;
    if (!draft.follow())
      return rejectChange('changedWhileRunning', target, viewport);
    const decision = checkWrite(draft.entry);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);
  }
  // A stroke that is still open can need a layer of its own, like a closed one.
  for (const draft of drafts) if (draft.needsLayer) draft.finishStroke();
  const [{ entry, options, group: dimensionGroupNumber }] = drafts;
  const refuse = (reason: 'locked' | 'representation') =>
    rejectChange(reason, options.target, initiator ?? options.viewport);

  const placed = place(drafts).map((item) => ({
    ...item,
    labelmapId: item.draft.labelmapId,
  }));
  /** Voxels that a locked segment keeps. Their marks stay in the proposal, which
   * shows them when it reopens and the lock is gone. */
  const blocked: Omitted = new Map();
  /** An application changed a stored voxel since. It leaves the proposal. */
  const omitted: Omitted = new Map();
  const conflictIn =
    (list: Omitted): Conflict =>
    (write, index) => {
      if (write.split) return;
      const { frame, stores, slices } = write;
      // Every image has a write of its own, and it holds one slice.
      const voxel = index + (stores[0].single ? slices[0] * frame.size : 0);
      for (const item of placed) {
        if (item.frame !== frame || item.labelmapId !== write.labelmapId)
          continue;
        const own = item.link.voxelOutside(voxel);
        if (own !== undefined) omit(list, item.draft, own);
      }
    };
  const stored = {
    dimensionGroupNumber,
    onConflict: conflictIn(omitted),
  };
  const [only] = placed;
  const mask = placed.length === 1 ? only.draft.singleMask : undefined;
  let patch =
    mask && patchFromMask(entry, only.draft.policy, only.frame, mask, stored);
  if (!patch) {
    try {
      const plan = planDrafts(placed, (draft, index) =>
        omit(blocked, draft, index)
      );
      if (!plan.empty)
        patch = createPatch(
          entry.parent,
          plan,
          [...new Set(drafts.map((draft) => draft.entry))],
          stored
        );
    } catch (error) {
      if (error instanceof GridMismatch) return refuse('representation');
      throw error;
    }
  }
  if (!patch) {
    // Nothing can be stored. Keep the proposal while a lock is the reason.
    if (blocked.size) return refuse('locked');
    // An unfinished gesture is no proposal, so there is nothing to decide.
    if (!drafts.some((draft) => draft.finished)) {
      for (const draft of drafts) draft.cancel();
      return false;
    }
  }
  // A decision about a stroke that is still open completes that stroke.
  for (const draft of drafts) draft.finishStroke();
  const change = previewChange([], drafts, omitted);
  const store = () =>
    decide(
      'labelmap',
      patch,
      {
        ...change,
        check(undo, presence) {
          const status = change.check(undo, presence);
          if (
            status !== true ||
            !undo ||
            presence ||
            patch?.check(undo) !== 'superseded'
          )
            return status;
          // Something else is stored everywhere. The strokes only return for
          // marks that Accept had nothing to store for.
          const replaced: Omitted = new Map();
          for (const list of [blocked, omitted])
            list.forEach((indices, draft) => {
              for (const index of indices) omit(replaced, draft, index);
            });
          patch.visitConflicts?.(undo, conflictIn(replaced));
          return drafts.some(
            (draft) =>
              !!draft.prompt ||
              (!!patch.visitConflicts && draft.hasMarks(replaced.get(draft)))
          )
            ? true
            : 'superseded';
        },
      },
      drafts
    );
  try {
    store();
  } catch (error) {
    // A segment needs a layer that cannot be made. The proposal is open again.
    if (error instanceof GridMismatch) return refuse('representation');
    throw error;
  }
  return true;
}

/** Voxels that stay out of a reopened stroke. */
type Omitted = Map<LabelmapDraft, Set<number>>;

function omit(list: Omitted, draft: LabelmapDraft, index: number) {
  let indices = list.get(draft);
  if (!indices) list.set(draft, (indices = new Set()));
  indices.add(index);
}

/** Explicit rejection has the same lifetime as acceptance, with no pixel
 * writes. A cancelled gesture has no result. */
export function rejectDrafts(
  group: readonly LabelmapDraft[],
  viewport: Types.IViewport
) {
  for (const draft of group) {
    if (!draft.follow())
      return rejectChange(
        'changedWhileRunning',
        draft.options.target,
        viewport
      );
  }
  const finished = group.filter((draft) => draft.finished);
  for (const draft of group) if (!draft.finished) draft.cancel();
  if (finished.length)
    decide('preview', undefined, previewChange([], finished), finished);
  return true;
}

/** Close the proposal and store the result as one step. Undo reopens the same
 * strokes, and neither direction calls accept or reject. A decision without a
 * patch changes no voxel, so it sends no data event. */
function decide(
  operationType: 'labelmap' | 'preview',
  patch: LabelmapPatch | undefined,
  close: EditPart,
  closed: readonly LabelmapDraft[]
) {
  const affected = new Set(closed.map((draft) => draft.entry));
  for (const entry of patch?.affected ?? []) affected.add(entry);
  performEdit({
    id: closed[0].memo.id,
    operationType,
    affected: [...affected],
    items: patch?.items,
    parts: [close, ...(patch ? [patch] : [])],
  });
}
