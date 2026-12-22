import { utilities, type Types } from '@cornerstonejs/core';
import { sparseMarks, type Marks } from '../utilities/segmentation/editRegions';
import {
  GridMismatch,
  LabelmapFrame,
} from '../utilities/segmentation/labelmapFrame';
import {
  announcePatch,
  createPatch,
  patchFromMask,
  type Conflict,
  type LabelmapPatch,
} from '../utilities/segmentation/labelmapPatch';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import {
  planLabelmapWrite,
  type FrameEdits,
} from '../utilities/segmentation/planLabelmapWrite';
import type { Segmentation } from '../types/SegmentationStateTypes';
import type { LabelmapDraft } from './draft';
import {
  checkWrite,
  dependOn,
  displayChanged,
  protectedBy,
  rejectChange,
  replayStatus,
} from '../stateManagement/records';

/** `shift` leads from an index of the draft to an index of the frame. */
type Placed = { draft: LabelmapDraft; frame: LabelmapFrame; shift: number };

function place(drafts: readonly LabelmapDraft[]): Placed[] {
  const placed = new Map<LabelmapDraft, Placed>();
  const frames: LabelmapFrame[] = [];
  // A volume holds the frames of single images, never the other way round.
  const wide = [...drafts].sort(
    (a, b) => Number(!!a.options.imageId) - Number(!!b.options.imageId)
  );
  for (const draft of wide) {
    let shift: number;
    let frame = frames.find((item) => {
      shift = item.shiftOf(draft.place);
      return shift !== undefined;
    });
    if (!frame) {
      shift = 0;
      const { imageId, viewport } = draft.options;
      frame = new LabelmapFrame(
        draft.entry.parent.data() as Segmentation,
        draft.labelmapId,
        draft.pixels,
        { volume: draft.cachedVolume, imageId, viewport },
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
  const { changes } = draft;
  if (!(changes instanceof MaskDelta))
    return sparseMarks(size, (visit) =>
      draft.forEachMark((index, paints) => visit(index + shift, paints))
    );
  const first = shift / size;
  return {
    slices: new Set([...changes.slices].map((slice) => slice + first)),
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
 */
export function acceptDrafts(
  group: LabelmapDraft[],
  initiator?: Types.IViewport
) {
  const drafts = [...group].sort((a, b) => (a.above(b) ? 1 : -1));
  for (const draft of drafts) {
    const { target } = draft.options;
    const viewport = initiator ?? draft.options.viewport;
    if (!draft.sameStorage())
      return rejectChange('changedWhileRunning', target, viewport);
    if (draft.prompts?.pending)
      return rejectChange('maskPending', target, viewport);
    const decision = checkWrite(draft.entry);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);
  }
  const [{ entry, options }] = drafts;
  const refuse = (reason: 'locked' | 'representation') =>
    rejectChange(reason, options.target, initiator ?? options.viewport);

  const placed = place(drafts);
  const omitted = new Map<LabelmapDraft, Set<number>>();
  const omit = (draft: LabelmapDraft, index: number) => {
    let indices = omitted.get(draft);
    if (!indices) omitted.set(draft, (indices = new Set()));
    indices.add(index);
  };
  const [only] = placed;
  const mask = placed.length === 1 ? only.draft.singleMask : undefined;
  let patch = mask && patchFromMask(entry, only.draft.policy, only.frame, mask);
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
        onBlocked: (index) => omit(draft, index - shift),
      });
    }
    try {
      const plan = planLabelmapWrite([...frames.values()]);
      if (!plan.empty)
        patch = createPatch(entry.parent, plan, [
          ...new Set(drafts.map((draft) => draft.entry)),
        ]);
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
    if (!drafts.some((draft) => draft.published)) {
      for (const draft of drafts) draft.cancel();
      return false;
    }
  }
  return decide(
    drafts,
    'accept',
    patch,
    (write, index) => {
      // An application changed a stored voxel since. It leaves the proposal.
      if (write.split) return;
      for (const { draft, shift } of placed)
        if (draft.labelmapId === write.labelmapId)
          omit(draft, write.stores[0].single ? index : index - shift);
    },
    omitted
  );
}

/** Explicit rejection has the same lifetime as acceptance, with no pixel
 * writes. A cancelled gesture or an unpublished request has no result. */
export function rejectDrafts(
  group: LabelmapDraft[],
  viewport: Types.IViewport
) {
  for (const draft of group) {
    if (!draft.sameStorage())
      return rejectChange(
        'changedWhileRunning',
        draft.options.target,
        viewport
      );
  }
  const published = group.filter((draft) => draft.published);
  for (const draft of group) if (!draft.published) draft.cancel();
  if (!published.length) return true;
  return decide(published, 'reject');
}

/** Retain the result once. History owns it while closed and the segmentation
 * owns it while open. Replaying a decision never calls accept or reject. A
 * decision without a patch changes no voxel, so it sends no data event. */
function decide(
  drafts: LabelmapDraft[],
  action: 'accept' | 'reject',
  patch?: LabelmapPatch,
  onConflict?: Conflict,
  omitted?: ReadonlyMap<LabelmapDraft, ReadonlySet<number>>
) {
  const decided = new Set(drafts);
  const targets = new Set(drafts.map((draft) => draft.entry));
  const affected = [...new Set([...targets, ...(patch?.affected ?? [])])];
  const [{ entry, group }] = drafts;
  const notify = (changed: boolean) => {
    if (changed) announcePatch(entry.parent, patch, group);
    for (const { target } of targets) displayChanged(undefined, target);
  };

  function restore(undo: boolean) {
    if (!undo) for (const draft of decided) draft.suspend(true);
    const changed = !!patch?.restore(undo, onConflict);
    if (undo) {
      for (const draft of decided) {
        // Leave protected or subsequently replaced voxels out of the stroke
        // that claimed them. Voxels that Accept found unchanged stay.
        if (!draft.prompts) {
          omitted?.get(draft)?.forEach((index) => draft.omit(index));
          // A fully omitted stroke never reopens. Only the strokes that
          // actually reopened must still be live when we replay the decision.
          if (!draft.changes.size) {
            decided.delete(draft);
            continue;
          }
        }
        draft.resume(true);
      }
    }
    notify(changed);
  }

  const memo: Types.Memo = {
    id: drafts[0].memo.id,
    operationType: action === 'reject' ? 'preview' : 'labelmap',
    canRestore(undo, presence) {
      const status = replayStatus(affected, presence);
      if (status !== true) return status;
      for (const draft of decided) {
        if (!draft.sameStorage(undo && patch?.moved.has(draft.entry)))
          return 'retired';
        if (!undo && draft.suspended) return 'retired';
      }
      // All strokes in a decision belong to one segmentation and phase.
      // A grouped accept-and-advance removes its own carried prompts first.
      for (const other of drafts[0].session ?? []) {
        if (undo ? !(presence && other.prompts?.carried) : !decided.has(other))
          return false;
      }
      return patch?.canRestore(undo) ?? true;
    },
    onBlocked() {
      const blocked = affected.find((item) => protectedBy(item, 'readOnly'));
      rejectChange(
        blocked ? 'readOnly' : 'changedWhileRunning',
        (blocked ?? entry).target
      );
    },
    restoreMemo: (undo = true) => restore(undo),
  };
  const changed = !!patch?.commit();
  for (const draft of decided) draft.suspend(true);
  // Listeners run last. An undo from one of them then finds this step.
  utilities.HistoryMemo.DefaultHistoryMemo.push(dependOn(memo, affected));
  notify(changed);
  return true;
}
