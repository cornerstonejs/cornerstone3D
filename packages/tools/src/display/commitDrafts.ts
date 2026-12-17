import { utilities, type Types } from '@cornerstonejs/core';
import { triggerSegmentationDataModified } from '../stateManagement/segmentation/events/triggerSegmentationDataModified';
import { planLabelmapWrite } from '../utilities/segmentation/planLabelmapWrite';
import type { LabelmapDraft } from './draft';
import {
  checkWrite,
  dependOn,
  displayChanged,
  protectedBy,
  rejectChange,
  replayStatus,
} from '../stateManagement/records';

type Pixels = Types.IVoxelManager<number>;
type Batch = {
  draft: LabelmapDraft;
  strokes: LabelmapDraft[];
  patch?: ReturnType<typeof planLabelmapWrite>;
};

/**
 * Plan final values once per target and buffer. A voxel belongs to the
 * last stroke over it, even when another segment was active before it.
 * The history entry keeps the individual strokes only for reopening.
 */
export function commitDrafts(
  group: LabelmapDraft[],
  preview: boolean,
  initiator?: Types.IViewport
) {
  const batches: Batch[] = [];
  const excluded = new Map<Pixels, Set<number>>();
  const drafts = [...group].sort((a, b) => a.order - b.order);
  for (const draft of drafts) {
    const {
      entry,
      pixels,
      options: { target },
    } = draft;
    const viewport = initiator ?? draft.options.viewport;
    if (!draft.sameStorage())
      return rejectChange('changedWhileRunning', target, viewport);
    if (draft.prompts?.pending)
      return rejectChange('maskPending', target, viewport);
    const decision = checkWrite(entry);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);
    const existing = batches.find(
      (b) => b.draft.entry === entry && b.draft.pixels === pixels
    );
    if (existing) existing.strokes.push(draft);
    else batches.push({ draft, strokes: [draft] });
  }

  let blocked = false;
  try {
    for (const batch of batches) {
      const {
        entry,
        pixels,
        options: { imageId },
        group: dimensionGroupNumber,
      } = batch.draft;
      const omit = (index: number, protectedPixel = false) => {
        if (protectedPixel) blocked = true;
        let skipped = excluded.get(pixels);
        if (!skipped) excluded.set(pixels, (skipped = new Set()));
        skipped.add(index);
      };
      batch.patch = planLabelmapWrite({
        entry,
        source: pixels,
        viewport: initiator ?? batch.draft.options.viewport,
        imageId,
        dimensionGroupNumber,
        omitted: preview ? omit : undefined,
        delta:
          preview && batch.strokes.length === 1
            ? batch.draft.singleMask
            : undefined,
        scan(visit) {
          for (const stroke of batch.strokes) {
            stroke.changes.forEach((value, index) => {
              if (!preview || stroke.owns(index, omit)) visit(value, index);
            });
          }
        },
      });
    }
  } catch (error) {
    for (const batch of [...batches].reverse()) batch.patch?.abort();
    throw error;
  }

  const edits = batches.filter((b) => b.patch);
  if (!edits.length && !drafts.some((d) => d.prompts)) {
    if (!preview) return false;
    if (blocked)
      return rejectChange(
        'locked',
        drafts[0].options.target,
        initiator ?? drafts[0].options.viewport
      );
    for (const draft of drafts) draft.cancel();
    return false;
  }

  return finishDrafts(drafts, preview ? 'accept' : 'commit', edits, excluded);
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
  return finishDrafts(published, 'reject', []);
}

/** Retain the result once. History owns it while closed and the segmentation
 * owns it while open. Replaying a decision never calls accept or reject. */
function finishDrafts(
  drafts: LabelmapDraft[],
  action: 'commit' | 'accept' | 'reject',
  edits: Batch[],
  excluded?: Map<Pixels, Set<number>>
) {
  const preview = action !== 'commit';
  const decided = preview ? new Set(drafts) : undefined;
  const targets = new Set(drafts.map((draft) => draft.entry));
  const affected = [
    ...new Set([...targets, ...edits.flatMap(({ patch }) => patch.affected)]),
  ];
  const moved = new Set(
    edits.filter(({ patch }) => patch.moved).map(({ draft }) => draft.entry)
  );
  function write(undo: boolean, first = false) {
    const notifications = new Map<string, Map<number, typeof edits>>();
    for (const edit of undo ? [...edits].reverse() : edits) {
      if (!edit.patch.apply(undo, first)) continue;
      const {
        group,
        options: {
          target: { segmentationId },
        },
      } = edit.draft;
      const groups = notifications.get(segmentationId) ?? new Map();
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(edit);
      notifications.set(segmentationId, groups);
    }
    for (const [segmentationId, groups] of notifications) {
      for (const [dimensionGroupNumber, changed] of groups) {
        const slices = changed.some((item) => !item.patch.slices)
          ? undefined
          : [...new Set(changed.flatMap((item) => item.patch.slices))].sort(
              (a, b) => a - b
            );
        const segment =
          changed.length === 1 && changed[0].patch.affected.length === 1
            ? changed[0].draft.options.target.segmentIndex
            : undefined;
        triggerSegmentationDataModified(segmentationId, slices, segment, {
          dimensionGroupNumber,
        });
      }
    }
  }

  function apply(undo: boolean, first = false) {
    if (decided && !undo) for (const draft of decided) draft.suspend(true);
    if (edits.length) write(undo, first);
    if (decided && undo) {
      for (const draft of decided) {
        // Drop protected or subsequently replaced voxels from every stroke.
        const skipped = excluded?.get(draft.pixels);
        if (skipped && !draft.prompts) {
          for (const index of skipped) draft.changes.delete(index);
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
    if (first)
      utilities.HistoryMemo.DefaultHistoryMemo.push(dependOn(memo, affected));
    if (preview)
      for (const entry of targets) displayChanged(undefined, entry.target);
  }
  const memo: Types.Memo = {
    id: drafts[0].memo.id,
    operationType: action === 'reject' ? 'preview' : 'labelmap',
    canRestore(undo, presence) {
      const status = replayStatus(affected, presence);
      if (status !== true) return status;
      for (const draft of decided ?? drafts) {
        if (!draft.sameStorage(undo && moved.has(draft.entry)))
          return 'retired';
        if (preview && !undo && draft.suspended) return 'retired';
      }
      // All strokes in a decision belong to one segmentation and phase.
      // A grouped accept-and-advance removes its own carried prompts first.
      if (decided) {
        for (const other of drafts[0].session ?? []) {
          if (
            undo ? !(presence && other.prompts?.carried) : !decided.has(other)
          )
            return false;
        }
      }
      for (const { patch } of edits) {
        const canRestore = patch.canRestore(undo);
        if (canRestore !== true) return canRestore;
      }
      return true;
    },
    onBlocked() {
      const blocked = affected.find((item) => protectedBy(item, 'readOnly'));
      rejectChange(
        blocked ? 'readOnly' : 'changedWhileRunning',
        (blocked ?? drafts[0].entry).target
      );
    },
    restoreMemo: (undo = true) => apply(undo),
  };
  apply(false, true);
  return true;
}
