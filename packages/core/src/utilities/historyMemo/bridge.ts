import type { HistoryMemo, Memo } from './index';

/** An unfinished gesture, such as the points of an open drawing, is no step
 * yet and moves before the list. Returning undefined passes the request
 * through to the recorded steps. */
export type Interaction = {
  available(undo: boolean): boolean | undefined;
  move(undo: boolean): boolean | undefined;
  /** A step could not finish, and its members went back. None of them hears of
   * it, because the data is as before. */
  onTakenBack?(): void;
  onPush?(): void;
  onClear?(): void;
};

/** What a check found out about a step:
 * - true: it can run.
 * - false: a restriction holds it for now.
 * - 'retired': its data is gone.
 * - 'superseded': later changes outside history replaced all that it did. */
export type ReplayStatus = boolean | 'retired' | 'superseded';

/** The status of a step with several parts. It never runs without a part whose
 * data is gone. A replaced part does not stop the others. */
export function combineStatus(states: readonly ReplayStatus[]): ReplayStatus {
  if (states.includes('retired')) return 'retired';
  if (states.includes(false)) return false;
  return states.length && states.every((state) => state === 'superseded')
    ? 'superseded'
    : true;
}

/** Internal link between Core's timeline and Tools' input handling. */
type Access = {
  connect(handler: Interaction): () => void;
  /** Disable timeline writes while a caller stages an atomic change. */
  guard<T>(beforeWrite: () => void, callback: () => T): T;
  retire(matches: (memo: Memo) => boolean): void;
  /** Tie a change of storage, which nobody can see, to the latest step. */
  amend(memo: Memo): void;
  /** True while Undo or Redo changes data. An edit has to wait. */
  replaying(): boolean;
};

const connections = new WeakMap<HistoryMemo, Access>();

export function bindTimeline(history: HistoryMemo, access: Access) {
  if (connections.has(history)) {
    throw new Error('History is already bound');
  }
  connections.set(history, access);
}

export function timelineOf(history: HistoryMemo): Access {
  const access = connections.get(history);
  if (!access) {
    throw new Error('Unknown history instance');
  }
  return access;
}
