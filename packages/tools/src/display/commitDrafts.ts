import { utilities, type Types } from '@cornerstonejs/core';
import { triggerSegmentationDataModified } from '../stateManagement/segmentation/events/triggerSegmentationDataModified';
import { planLabelmapWrite } from '../utilities/segmentation/planLabelmapWrite';
import type { LabelmapDraft } from './draft';
import {
  checkWrite,
  protectedBy,
  rejectChange,
  replayStatus,
  type Entry,
} from './targets';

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
  settling = false
) {
  const batches: Batch[] = [];
  const accepted = new Map<Pixels, Map<number, number>>();
  const drafts = [...group].sort((a, b) => a.order - b.order);
  for (const draft of drafts) {
    const {
      entry,
      pixels,
      options: { target, viewport },
    } = draft;
    if (!draft.sameStorage())
      return rejectChange('changedWhileRunning', target, viewport);
    if (!settling && draft.prompts?.pending)
      return rejectChange('maskPending', target, viewport);
    const decision = checkWrite(entry);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);
    const existing = batches.find(
      (b) => b.draft.entry === entry && b.draft.pixels === pixels
    );
    if (existing) existing.strokes.push(draft);
    else batches.push({ draft, strokes: [draft] });
    if (preview && !accepted.has(pixels)) accepted.set(pixels, new Map());
  }

  let changed = false;
  try {
    for (const batch of batches) {
      const {
        entry,
        pixels,
        options: { viewport, imageId },
        group: dimensionGroupNumber,
      } = batch.draft;
      batch.patch = planLabelmapWrite({
        entry,
        source: pixels,
        viewport,
        imageId,
        dimensionGroupNumber,
        accepted: accepted.get(pixels),
        scan(visit) {
          for (const stroke of batch.strokes) {
            for (const [index, value] of stroke.changes) {
              if (preview && !stroke.owns(index)) continue;
              if (pixels.getAtIndex(index) !== value) changed = true;
              visit(value, index);
            }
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
    if (changed)
      return rejectChange(
        'locked',
        drafts[0].options.target,
        drafts[0].options.viewport
      );
    for (const draft of drafts) draft.cancel();
    return false;
  }

  const affected: Entry[] = [
    ...new Set(batches.flatMap((b) => b.patch?.affected ?? [b.draft.entry])),
  ];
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

  const leavesDraft = () =>
    preview && drafts.some((draft) => draft.wouldLeaveDraft());
  const memo: Types.Memo = {
    id: drafts[0].memo.id,
    operationType: 'labelmap',
    canRestore(undo, presence) {
      if (preview && !undo && drafts.some((draft) => !draft.canRedo(memo)))
        return 'retired';
      const status = replayStatus(affected, presence);
      if (status !== true) return status;
      if (undo && leavesDraft()) return false;
      for (const { draft, patch } of edits) {
        if (!draft.sameStorage(undo && patch.moved)) return 'retired';
        const canRestore = patch.canRestore(undo);
        if (canRestore !== true) return canRestore;
      }
      return true;
    },
    onBlocked: (undo) =>
      rejectChange(
        undo && leavesDraft() ? 'previewShown' : 'readOnly',
        affected.find((item) => protectedBy(item, 'readOnly'))?.target
      ),
    restoreMemo(undo = true) {
      if (!undo && preview) for (const draft of drafts) draft.suspend();
      write(undo);
      if (undo && preview) {
        for (const draft of drafts) {
          // Drop protected or subsequently replaced voxels from every stroke.
          const keep = accepted.get(draft.pixels);
          if (!draft.prompts)
            for (const index of draft.changes.keys())
              if (!keep.has(index)) draft.changes.delete(index);
          draft.resume(memo);
        }
      }
    },
  };
  if (preview) for (const draft of drafts) draft.suspend();
  write(false, true);
  utilities.HistoryMemo.DefaultHistoryMemo.push(memo);
  return true;
}
