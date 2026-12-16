import {
  eventTarget,
  triggerEvent,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import { liveContour, type LiveContour } from './annotation/liveContour';
import { check, checkData } from '../display/evaluation';
import { released } from '../display/lifetime';
import { itemDisplay } from '../display/itemDisplay';
import type {
  ItemDisplay,
  AnnotationTarget,
  SegmentationTarget,
  SegmentTarget,
  CollectionTarget,
} from '../display/types';
import { Events } from '../enums';
import { stage, publish, type Prepared } from './batch';
import {
  accessChanged,
  assertId,
  onAttach,
  onDetach,
  annotationEntry,
  dependOn,
  displayChanged,
  getEntry,
  guardMemo,
  isCurrent,
  protectedBy,
  segmentationEntry,
  type Entry,
} from './records';

export interface Lockable {
  /** Effective user lock, including ancestor locks. */
  readonly isLocked: boolean;
  /** Effective application protection. */
  readonly isReadOnly: boolean;
  lock(): boolean;
  unlock(): boolean;
}
export interface LiveCollection extends Lockable {
  readonly display: ItemDisplay<CollectionTarget>;
}
export interface LiveAnnotation extends Lockable {
  readonly display: ItemDisplay<AnnotationTarget>;
  readonly contour?: LiveContour;
}
export interface LiveSegment extends Lockable {
  readonly display: ItemDisplay<SegmentTarget>;
}
export interface LiveSegmentation extends Lockable {
  readonly display: ItemDisplay<SegmentationTarget>;
  segment(index: number): LiveSegment | undefined;
}

type Change = { entry: Entry; locked: boolean };

// This secondary index exists for the legacy aggregate event only.
const lockedIds = new Set<string>();
onAttach((entry) => {
  if (entry.target.annotationUID && entry.locked)
    lockedIds.add(entry.target.annotationUID);
});
onDetach((entry) => {
  if (entry.target.annotationUID) lockedIds.delete(entry.target.annotationUID);
});

function applyLocks(
  changes: readonly Change[],
  undo = false,
  memo?: Types.Memo
) {
  const added: string[] = [];
  const removed: string[] = [];
  const masks = new Set<string>();
  for (const { entry, locked } of changes) {
    entry.locked = undo ? !locked : locked;
    entry.revision++;
    const { annotationUID, segmentationId } = entry.target;
    if (annotationUID) {
      if (entry.locked) lockedIds.add(annotationUID);
      else lockedIds.delete(annotationUID);
      (entry.locked ? added : removed).push(annotationUID);
    }
    if (segmentationId) masks.add(segmentationId);
  }
  // One memo already describes every change. Opening a temporary history
  // group here would absorb new edits made by a lock-event listener.
  if (memo) utilities.HistoryMemo.DefaultHistoryMemo.push(memo);
  // A cancelled stroke must observe the entire new policy.
  accessChanged();
  if (added.length || removed.length) {
    const locked = [...lockedIds];
    triggerEvent(eventTarget, Events.ANNOTATION_LOCK_CHANGE, {
      added,
      removed,
      locked,
    });
  }
  for (const segmentationId of masks) {
    triggerEvent(eventTarget, Events.SEGMENTATION_MODIFIED, { segmentationId });
  }
  if (added.length + removed.length !== changes.length) {
    displayChanged(
      undefined,
      changes.length === 1 ? changes[0].entry.target : undefined
    );
  }
}

function prepareLocks(
  commands: readonly Change[],
  viewport?: Types.IViewport
): Prepared {
  const choices = new Map<Entry, boolean>();
  for (const { entry, locked } of commands) {
    if (!isCurrent(entry))
      return { ok: false, reason: 'noTarget', target: entry.target };
    if (choices.has(entry) && choices.get(entry) !== locked) {
      throw new Error('Conflicting locks on the same item');
    }
    choices.set(entry, locked);
  }
  if (viewport && released(viewport)) return { ok: false, reason: 'view' };
  const changes: Change[] = [];
  for (const [entry, locked] of choices) {
    let covered = false;
    for (let parent = entry.parent; parent; parent = parent.parent) {
      if (!choices.has(parent)) continue;
      if (choices.get(parent) !== locked)
        throw new Error('Conflicting locks on parent and child');
      covered = true;
    }
    // Locking a parent covers its children without creating extra direct
    // locks. An explicit unlock must also clear each named direct lock.
    if (covered && locked) continue;
    const { target } = entry;
    const result = viewport
      ? check(viewport, 'lock', target, choices)
      : checkData('lock', target, choices);
    if ('reason' in result) return { ok: false, reason: result.reason, target };
    if (entry.locked !== locked) changes.push({ entry, locked });
  }
  return {
    ok: true,
    commit() {
      if (!changes.length) return false;
      const memo = guardMemo(
        {
          id: changes[0].entry.key,
          operationType: 'lock',
          restoreMemo: (undo = true) =>
            publish(() => applyLocks(changes, undo)),
        },
        changes.map((item) => item.entry)
      );
      applyLocks(changes, false, memo);
      return true;
    },
  };
}

const handles = new WeakMap<Entry, Lockable>();
function live(entry?: Entry): Lockable | undefined {
  if (!entry) return;
  const existing = handles.get(entry);
  if (existing) return existing;
  const handle: Lockable = {
    get isLocked() {
      return isCurrent(entry) && protectedBy(entry, 'locked');
    },
    get isReadOnly() {
      return isCurrent(entry) && protectedBy(entry, 'readOnly');
    },
    lock: () => stage(prepareLocks, { entry, locked: true }),
    unlock: () => stage(prepareLocks, { entry, locked: false }),
  };
  // Most callers only ask for locks. Do not allocate a display until first use.
  let display: ReturnType<typeof itemDisplay>;
  Object.defineProperty(handle, 'display', {
    get: () => (display ??= itemDisplay(entry)),
  });
  if (entry.target.annotationUID)
    Object.defineProperty(handle, 'contour', {
      get: () => (isCurrent(entry) ? liveContour(entry) : undefined),
    });
  const { segmentationId, segmentIndex } = entry.target;
  if (segmentationId && !segmentIndex) {
    (handle as LiveSegmentation).segment = (index) => {
      if (!Number.isSafeInteger(index) || index < 1)
        throw new RangeError('Segment index must be a positive integer');
      return isCurrent(entry)
        ? (live(getEntry({ segmentationId, segmentIndex: index })) as
            | LiveSegment
            | undefined)
        : undefined;
    };
  }
  handles.set(entry, dependOn(Object.freeze(handle), [entry]));
  return handle;
}

export function liveAnnotation(uid: string): LiveAnnotation | undefined {
  return live(annotationEntry(assertId(uid))) as LiveAnnotation | undefined;
}
export function liveSegmentation(id: string): LiveSegmentation | undefined {
  return live(segmentationEntry(assertId(id))) as LiveSegmentation | undefined;
}
export const collections = {
  get(collectionId: string): LiveCollection | undefined {
    return live(getEntry({ collectionId })) as LiveCollection | undefined;
  },
};
