import {
  combineStatus,
  timelineOf,
  type ReplayStatus,
} from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { utilities, type Types } from '@cornerstonejs/core';
import {
  canReattach,
  dependOn,
  isCurrent,
  protectedBy,
  rejectChange,
  replayStatus,
  type Entry,
} from './records';

/** Which items exist after the group members that replay first. Without it a
 * check sees the data as the replay itself will find it. */
export type Presence = Map<object, boolean>;

/**
 * One reversible part of an edit. It changes data and sends no event, so an
 * edit with several parts is never visible half done. The parts replay in
 * order, and Undo runs them backwards.
 */
export type EditPart = {
  /** Read only. With `presence`, other members of a group replay first. Check
   * only what they cannot change. */
  check?(undo: boolean, presence?: Presence): ReplayStatus;
  /** `first` is the edit itself, before history knows it. */
  replay(undo: boolean, first?: boolean): void;
  /** Runs once after all parts, when history has moved. */
  announce?(undo: boolean, first?: boolean): void;
};

/** An item that an edit creates or deletes. `stays` tells that Undo of a
 * creation left it, because something else uses it by now. */
export type EditItem = {
  entry: Entry;
  added: boolean;
  stays?: () => boolean;
};

export type EditStep = {
  parts: readonly EditPart[];
  /** Existing items whose data the edit changes. A read-only one holds the
   * step, and a removed one ends it. */
  affected: readonly Entry[];
  /** What the edit creates or deletes. */
  items?: readonly EditItem[];
  /** Items that the parts bring, take or check themselves. Unloading one ends
   * the step. Read once, after the edit ran. */
  owned?: () => Iterable<Entry>;
  /** With an id, Undo and Redo send HISTORY_UNDO and HISTORY_REDO. */
  id?: string;
  operationType?: string;
};

/** Run every part or none. */
function run({ parts }: EditStep, undo: boolean, first?: boolean) {
  const done: EditPart[] = [];
  try {
    for (const part of undo ? [...parts].reverse() : parts) {
      part.replay(undo, first);
      done.push(part);
    }
  } catch (error) {
    for (const part of done.reverse()) part.replay(!undo, first);
    throw error;
  }
}

let follow = () => {};
/** Open previews follow the storage of an edit before anybody hears of it. */
export function followEdits(callback: () => void) {
  follow = callback;
}

function announce({ parts }: EditStep, undo: boolean, first?: boolean) {
  follow();
  for (const part of undo ? [...parts].reverse() : parts)
    part.announce?.(undo, first);
}

/** The item has to be there to leave, and its place has to be free to return. */
function itemStatus(
  { entry, added, stays }: EditItem,
  undo: boolean,
  presence?: Presence
): ReplayStatus {
  const leaves = undo === added;
  const present = presence?.get(entry) ?? isCurrent(entry);
  if (
    leaves
      ? !present
      : !canReattach(entry, undefined, presence) && !(present && stays?.())
  )
    return 'retired';
  presence?.set(entry, !leaves);
  return !protectedBy(entry, 'readOnly');
}

/** The step as an entry of the history. A tool that made its memo when the
 * gesture began passes it, and pushes it when the gesture ends. */
export function memoOf(
  step: EditStep,
  memo: Partial<Types.Memo> = {}
): Types.Memo {
  const { items = [], parts, id, operationType } = step;
  const own = items.map((item) => item.entry);
  const affected = step.affected.filter((entry) => !own.includes(entry));
  const all = [...own, ...affected, ...(step.owned?.() ?? [])];
  return dependOn<Types.Memo>(
    Object.assign(memo, {
      id,
      operationType,
      canRestore(undo: boolean, presence?: Presence) {
        const access = combineStatus([
          ...items.map((item) => itemStatus(item, undo, presence)),
          replayStatus(affected, presence),
        ]);
        if (access === 'retired') return access;
        const status = combineStatus(
          parts.map((part) => part.check?.(undo, presence) ?? true)
        );
        // A lock holds only a step that still has something to restore.
        return status === true ? access : status;
      },
      onBlocked() {
        const held = all.find((entry) => protectedBy(entry, 'readOnly'));
        rejectChange(
          held ? 'readOnly' : 'changedWhileRunning',
          (held ?? all[0])?.target
        );
      },
      restoreMemo: (undo = true) => run(step, undo),
      onRestored: (undo: boolean) => announce(step, undo),
    }),
    all
  );
}

const history = utilities.HistoryMemo.DefaultHistoryMemo;

/**
 * Put an edit that has been applied on the one timeline. Every built-in edit
 * of a segmentation, stored or pending, gets its step here.
 */
export function recordEdit(step: EditStep) {
  history.push(memoOf(step));
  follow();
}

/** The library moved the voxels of an item, and nobody can see it. The change
 * belongs to the latest step, so it takes no press of its own. That step can be
 * about something else, so nothing that happens to this item stops it. */
export function recordStorage(entry: Entry | undefined, part: EditPart) {
  follow();
  let runs = false;
  const memo: Types.Memo = {
    canRestore(undo, presence) {
      if (!presence)
        runs = (!entry || isCurrent(entry)) && part.check?.(undo) === true;
      return 'superseded';
    },
    restoreMemo(undo = true) {
      if (runs) part.replay(undo);
    },
    onRestored(undo) {
      if (!runs) return;
      follow();
      part.announce?.(undo);
    },
  };
  timelineOf(history).amend(dependOn(memo, entry ? [entry] : []));
}

/** Apply an edit, record it and then tell everyone. An error leaves the data
 * and history as they were. */
export function performEdit(step: EditStep, record = true) {
  run(step, false, true);
  if (record) recordEdit(step);
  announce(step, false, true);
}
