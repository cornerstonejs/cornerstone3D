import type { HistoryMemo, Memo } from './index';

// Returning undefined passes the request through to committed history.
export type Interaction = {
  available(undo: boolean): boolean | undefined;
  move(undo: boolean): boolean | undefined;
  // A short-lived edit is kept by its owner. Only compare its position here.
  choose?(
    undo: boolean,
    nextOrder: number
  ): { allowed: boolean; move(): boolean } | undefined;
  beforeRestore?(undo: boolean): void;
  onPush?(): void;
  onClear?(): void;
};

/** Internal link between Core's timeline and Tools' input handling. */
type Access = {
  connect(handler: Interaction): () => void;
  /** Disable timeline writes while a caller stages an atomic change. */
  guard<T>(beforeWrite: () => void, callback: () => T): T;
  mark(edit?: boolean): number;
  retire(matches: (memo: Memo) => boolean): void;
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
