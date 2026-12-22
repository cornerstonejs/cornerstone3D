import { utilities, type Types } from '@cornerstonejs/core';
import { sparseMarks, type Marks } from '../utilities/segmentation/editRegions';
import {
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
} from '../utilities/segmentation/planLabelmapWrite';
import type { Segmentation } from '../types/SegmentationStateTypes';
import type { LabelmapDraft } from './draft';
import { previewChange } from './previewChange';
import { performEdit, type EditPart } from '../stateManagement/editHistory';
import { checkWrite, rejectChange } from '../stateManagement/records';

/** `shift` leads from an index of the draft to an index of the frame. */
type Placed = { draft: LabelmapDraft; frame: LabelmapFrame; shift: number };

function place(drafts: readonly LabelmapDraft[]): Placed[] {
  const placed = new Map<LabelmapDraft, Placed>();
  const frames: LabelmapFrame[] = [];
  // A volume holds the frames of single images, never the other way round.
  const wide = [...drafts].sort(
    (a, b) => Number(!!a.place.imageId) - Number(!!b.place.imageId)
  );
  for (const draft of wide) {
    let shift: number;
    let frame = frames.find((item) => {
      shift = item.shiftOf(draft.place);
      return shift !== undefined;
    });
    if (!frame) {
      shift = 0;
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
    }
    placed.set(draft, { draft, frame, shift });
  }
  return drafts.map((draft) => placed.get(draft));
}

/** The marks of a stroke in the frame. A prediction can be large, so read its
 * slices one at a time. */
function marksOf({ draft, frame: { size }, shift }: Placed): Marks {
  if (!draft.slices)
    return sparseMarks(size, (visit) =>
      draft.forEachMark((index, paints) => visit(index + shift, paints))
    );
  const first = shift / size;
  return {
    slices: new Set([...draft.slices].map((slice) => slice + first)),
    visit(slice, { paint, erase }) {
      const from = (slice - first) * size;
      draft.forEachMark(
        (index, paints) => (paints ? paint : erase)(index - from),
        from,
        from + size
      );
    },
  };
}

/**
 * Store everything that the preview shows, as one decision. The strokes run
 * again in order through the planner of a direct edit, each with the policy it
 * started with. So a later stroke wins a voxel, a put-back voxel is no mark,
 * and all segments that lose voxels are part of the same step.
 *
 * With `gesture` the tool accepts its own stroke on release. Nobody has seen a
 * proposal, so Undo goes back to the state before the gesture.
 */
export function acceptDrafts(
  group: readonly LabelmapDraft[],
  initiator?: Types.IViewport,
  gesture = false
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
  const [{ entry, options, group: dimensionGroupNumber }] = drafts;
  const refuse = (reason: 'locked' | 'representation') =>
    rejectChange(reason, options.target, initiator ?? options.viewport);

  const placed = place(drafts).map((item) => ({
    ...item,
    labelmapId: item.draft.labelmapId,
  }));
  const omitted: Omitted = new Map();
  /** An application changed a stored voxel since. It leaves the proposal. */
  const conflictIn =
    (list: Omitted): Conflict =>
    (write, index) => {
      if (write.split) return;
      for (const { draft, shift, labelmapId } of placed)
        if (labelmapId === write.labelmapId)
          omit(list, draft, write.stores[0].single ? index : index - shift);
    };
  const stored = { dimensionGroupNumber, onConflict: conflictIn(omitted) };
  const [only] = placed;
  const mask = placed.length === 1 ? only.draft.singleMask : undefined;
  let patch =
    mask && patchFromMask(entry, only.draft.policy, only.frame, mask, stored);
  if (!patch) {
    const frames = new Map<LabelmapFrame, FrameEdits>();
    for (const item of placed) {
      const { draft, frame, shift } = item;
      let edits = frames.get(frame);
      if (!edits) frames.set(frame, (edits = { frame, edits: [] }));
      edits.edits.push({
        target: draft.entry,
        policy: draft.policy,
        marks: marksOf(item),
        onBlocked: (index) => omit(omitted, draft, index - shift),
      });
    }
    try {
      const plan = planLabelmapWrite([...frames.values()]);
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
    if (omitted.size || drafts.some((draft) => draft.locked))
      return refuse('locked');
    // An unfinished gesture is no proposal, so there is nothing to decide.
    if (gesture || !drafts.some((draft) => draft.finished)) {
      for (const draft of drafts) draft.cancel();
      return false;
    }
  }
  if (gesture) {
    decide('labelmap', patch, endGesture(drafts), []);
    return true;
  }
  // A decision about a stroke that is still open completes that stroke.
  for (const draft of drafts) draft.finishStroke();
  const change = previewChange([], drafts, omitted);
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
        omitted.forEach((indices, draft) =>
          replaced.set(draft, new Set(indices))
        );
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

/** The marks of a stored gesture have no further use. They only come back when
 * the store itself fails. */
function endGesture(drafts: readonly LabelmapDraft[]): EditPart {
  return {
    replay(undo, first) {
      if (!first) return;
      for (const draft of drafts)
        if (undo) draft.open();
        else draft.conceal();
    },
  };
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
    id: closed[0]?.memo.id ?? utilities.uuidv4(),
    operationType,
    affected: [...affected],
    parts: [close, ...(patch ? [patch] : [])],
  });
}
