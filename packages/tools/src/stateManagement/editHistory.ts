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
export function replayAll(
  parts: readonly Pick<EditPart, 'replay'>[],
  undo: boolean,
  first?: boolean
) {
  const done: (typeof parts)[number][] = [];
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

let tellsReplay = false;
/** Whether an event of this moment tells what Undo or Redo changed. */
export const announcingReplay = () => tellsReplay || replaying();

function announce(
  { parts }: EditStep,
  undo: boolean,
  first?: boolean,
  replay = !first
) {
  // A listener can make an edit of its own.
  const outer = tellsReplay;
  tellsReplay = replay;
  try {
    follow();
    for (const part of undo ? [...parts].reverse() : parts)
      part.announce?.(undo, first);
  } finally {
    tellsReplay = outer;
  }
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
      restoreMemo: (undo = true) => replayAll(parts, undo),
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

/** Put a finished gesture on the timeline. Its tool made the memo when the
 * gesture began. Nothing is recorded when the gesture changed nothing. */
export function recordGesture(memo?: Types.Memo) {
  if (!memo?.commitMemo?.()) return;
  history.push(memo);
  follow();
}

/** Voxels that the library moved to another place, where nobody can see a
 * change. The move has happened already. */
export type StorageChange = { entry?: Entry; part: EditPart };

/** The change goes along with a step. That step can be about something else, so
 * nothing that happens to this item stops it. */
function storageMemo({ entry, part }: StorageChange): Types.Memo {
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
  return dependOn(memo, entry ? [entry] : []);
}

/** Steps bring their own storage changes back, so nobody makes one now. */
export const replaying = () => timelineOf(history).replaying();

/** The change belongs to the latest step, so it takes no press of its own. The
 * steps that Redo would run stay. */
export function recordStorage(change: StorageChange) {
  follow();
  timelineOf(history).amend(storageMemo(change));
}

/**
 * Apply an edit, record it and then tell everyone. An error leaves the data
 * and history as they were. `storage` was made for this edit. It returns before
 * the edit on Redo, and leaves after it on Undo.
 *
 * The memo of an application can call an edit, which then belongs to its step.
 * Listeners hear of it when that replay is over. What they do is a step of its
 * own, and history takes none during a replay.
 */
export function performEdit(
  step: EditStep,
  record = true,
  storage: readonly StorageChange[] = []
) {
  try {
    replayAll(step.parts, false, true);
  } catch (error) {
    for (const { part } of [...storage].reverse()) part.replay(true);
    throw error;
  }
  if (record && storage.length) {
    history.startGroupRecording();
    for (const change of storage) history.push(storageMemo(change));
    recordEdit(step);
    history.endGroupRecording();
  } else if (record) recordEdit(step);
  else for (const change of storage) recordStorage(change);
  const replay = replaying();
  const tell = () => announce(step, false, true, replay);
  if (replay) history.afterGroup(tell, tell);
  else tell();
}
