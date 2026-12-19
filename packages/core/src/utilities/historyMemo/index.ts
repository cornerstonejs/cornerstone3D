import { bindTimeline, type Interaction } from './bridge';
import eventTarget from '../../eventTarget';

import Events from '../../enums/Events';

export type Memo = {
  /** Optional live owners of an application step. Tools retires the entire
   * group when any of these objects is unloaded. */
  dependencies?: readonly object[];

  /**
   * Called before replay, including for every member of a group. Return false
   * for a temporary restriction, or 'retired' if the original data is gone.
   * Group checks run in replay order. A create or delete may record whether
   * each object will exist in the temporary presence map. Subsequent checks
   * may consult it. Never mutate application data during a query.
   */
  canRestore?: (
    undo: boolean,
    presence?: Map<object, boolean>
  ) => boolean | 'retired';

  /** Called once on an attempted, blocked replay. Never called for a query. */
  onBlocked?: (undo: boolean) => void;

  /**
   * This restores memo state.  It is an undo if undo is true, or a redo if it
   * is false.
   */
  restoreMemo: (undo?: boolean) => void;

  /**
   * An optional function that will be called to commit any changes that have
   * occurred in a memo.  This allows recording changes that are ongoing to a memo
   * and then being able to undo them without having to record the entire state at the
   * time the memo is initially created.  See createLabelmapMemo for an example
   * use.
   *
   * @return true if this memo contains any data, if so it should go on the memo ring
   *    after the commit is completed.
   */
  commitMemo?: () => boolean;

  /**
   * Unique identifier for the memo.
   */
  id?: string;

  /**
   * Operation type for the memo. This is used to identify the type of operation
   * when dispatching history events. Examples include 'labelmap', 'annotation', etc.
   */
  operationType?: string;
};

/**
 * This is a function which can be implemented to create a memo and then pass
 * the implementing class instead of a new memo itself.
 */
export type Memoable = {
  createMemo: () => Memo;
};

type Entry = Memo | Memo[];

function resolveMemo(item: Memo | Memoable): Memo | undefined {
  return item && ('restoreMemo' in item ? item : item.createMemo?.());
}

/**
 * A bounded chronological list. The cursor is the position between the last
 * applied entry and the first redo entry. Groups occupy exactly one position.
 */
export class HistoryMemo {
  public readonly label: string;
  private _size: number;
  private entries: Array<{ entry: Entry; order: number }> = [];
  private order = 0;
  private groupOrder = 0;
  private cursor = 0;
  private depth = 0;
  private group: Memo[] = [];
  private groupRetired = false;
  private phase: 'idle' | 'input' | 'restore' = 'idle';
  private interaction?: Interaction;
  private beforeWrite?: () => void;
  private waiting: Array<{ run: () => void; cancel?: () => void }> = [];

  constructor(label = 'Tools', size = 50) {
    this.label = label;
    this._size = size;
    this.validateSize(size);
    bindTimeline(this, {
      connect: (handler) => this.connect(handler),
      guard: (beforeWrite, callback) => {
        const previous = this.beforeWrite;
        this.beforeWrite = beforeWrite;
        try {
          return callback();
        } finally {
          this.beforeWrite = previous;
        }
      },
      mark: (edit) => this.markInteraction(edit),
      retire: (matches) => this.retire(matches),
    });
  }

  private validateSize(size: number) {
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new RangeError('History size must be a nonnegative integer');
    }
  }

  public get size() {
    return this._size;
  }

  /** Changing capacity clears the list, including a pending group. */
  public set size(size: number) {
    this.beforeWrite?.();
    this.validateSize(size);
    this._size = size;
    this.clear();
  }

  public clear() {
    this.beforeWrite?.();
    this.entries = [];
    this.cursor = 0;
    this.depth = 0;
    this.group = [];
    this.groupRetired = false;
    this.interaction?.onClear?.();
    const pending = this.waiting;
    this.waiting = [];
    for (const job of pending) job.cancel?.();
    this.notify();
  }

  private connect(interaction: Interaction) {
    if (this.interaction) {
      throw new Error('History already has an interaction handler');
    }
    this.interaction = interaction;
    let active = true;
    return () => {
      if (active && this.interaction === interaction) {
        this.interaction = undefined;
      }
      active = false;
    };
  }

  /** Remove whole actions and keep the cursor between the same surviving
   * undo and redo entries. Never run a replay guard to discover dependencies. */
  private retire(matches: (memo: Memo) => boolean) {
    let cursor = 0;
    const kept = this.entries.filter(({ entry }, index) => {
      if (Array.isArray(entry) ? entry.some(matches) : matches(entry)) {
        return false;
      }
      if (index < this.cursor) cursor++;
      return true;
    });
    if (this.group.some(matches)) {
      this.group = [];
      this.groupRetired = true;
    }
    if (kept.length !== this.entries.length) {
      this.entries = kept;
      this.cursor = cursor;
      this.notify();
    }
  }

  public get canUndo() {
    return this.available(true);
  }

  public get canRedo() {
    return this.available(false);
  }

  private available(undo: boolean) {
    if (this.depth || this.phase === 'restore') {
      return false;
    }
    const available = this.interaction?.available(undo);
    if (available !== undefined) return available;
    const next = this.next(undo);
    const pending = this.interaction?.choose?.(undo, next?.order ?? 0);
    return pending ? pending.allowed : !!next && !next.blocked;
  }

  /** Availability checks are read-only. Traversal permanently forgets an
   * obsolete step, even if an unrecorded write later recreates its value. */
  private next(undo: boolean, consume = false) {
    let index = this.cursor - Number(undo);
    while (index >= 0 && index < this.entries.length) {
      const { entry, order } = this.entries[index];
      const steps = Array.isArray(entry) ? entry : [entry];
      const ordered = undo && steps.length > 1 ? [...steps].reverse() : steps;
      const presence =
        steps.length > 1 ? new Map<object, boolean>() : undefined;
      const states = ordered.map(
        (step) => step.canRestore?.(undo, presence) ?? true
      );
      // Never replay only part of an obsolete compound operation.
      if (!states.includes('retired')) {
        return {
          index,
          entry,
          order,
          ordered,
          blocked: ordered[states.indexOf(false)],
        };
      }
      if (consume) {
        this.entries.splice(index, 1);
        if (undo) this.cursor--;
        index = this.cursor - Number(undo);
      } else {
        index += undo ? -1 : 1;
      }
    }
  }

  /** Stop at the first live blocked step. Return whether anything moved. */
  public undo(items = 1): boolean {
    return this.move(true, items);
  }

  public redo(items = 1): boolean {
    return this.move(false, items);
  }

  public undoIf(condition: (item: Entry) => boolean): boolean {
    return this.move(true, 1, condition);
  }

  private move(
    undo: boolean,
    count: number,
    condition?: (item: Entry) => boolean
  ) {
    this.beforeWrite?.();
    if (this.phase !== 'idle' || this.depth || !(count > 0)) {
      return false;
    }
    let moved = false;
    // clear() replaces this list. A synchronous listener may close the read
    // from a restore, a prediction cancellation, or a history event.
    const entries = this.entries;
    try {
      while (count-- > 0 && this.entries === entries && !this.depth) {
        // Each press can finish another point or close a drawing. Flushing
        // a pending click can itself record a step, but cannot re-enter undo.
        if (!condition && this.interaction) {
          this.phase = 'input';
          const handled = this.interaction.move(undo);
          if (handled === false) break;
          if (handled === true) {
            moved = true;
            continue;
          }
          if (this.entries !== entries || this.depth) break;
        }
        this.phase = 'restore';
        const next = this.next(undo, !condition);
        const pending =
          !condition && this.interaction?.choose?.(undo, next?.order ?? 0);
        if (pending) {
          if (!pending.move()) break;
          moved = true;
          continue;
        }
        if (!next || (condition && !condition(next.entry))) {
          break;
        }
        if (next.blocked) {
          next.blocked.onBlocked?.(undo);
          break;
        }
        this.interaction?.beforeRestore?.(undo);
        if (this.entries !== entries) break;
        const { ordered } = next;
        try {
          if (!this.restore(ordered, undo)) break;
        } catch (error) {
          // restore rolls back completed members. Quarantine the entire
          // failed step so that the next command can reach independent work.
          // An observer can replace the timeline while the callback runs.
          if (
            this.entries === entries &&
            entries[next.index]?.entry === next.entry
          ) {
            entries.splice(next.index, 1);
            if (undo) this.cursor--;
            this.notify();
          }
          throw error;
        }
        moved = true;
        if (this.entries !== entries) break;
        entries[next.index].order = ++this.order;
        this.cursor = next.index + Number(!undo);
        // Observers can change permissions. Publish only after every part
        // succeeded, and inspect permissions again before the next step.
        for (const memo of ordered) {
          if (this.entries !== entries) break;
          if (memo.id) {
            eventTarget.dispatchEvent(
              new CustomEvent(
                undo ? Events.HISTORY_UNDO : Events.HISTORY_REDO,
                {
                  detail: {
                    isUndo: undo,
                    id: memo.id,
                    operationType: memo.operationType ?? 'annotation',
                    memo,
                  },
                }
              )
            );
          }
        }
      }
    } finally {
      this.phase = 'idle';
      if (moved) this.notify();
      this.flush();
    }
    return moved;
  }

  private restore(ordered: Memo[], undo: boolean): boolean {
    const entries = this.entries;
    const applied: Memo[] = [];
    let complete = false;
    try {
      for (const memo of ordered) {
        // A prior member may have synchronously changed an application policy.
        // beforeRestore can publish an event even before the first edit.
        if ((memo.canRestore?.(undo) ?? true) !== true) {
          memo.onBlocked?.(undo);
          return false;
        }
        memo.restoreMemo(undo);
        if (this.entries !== entries) return true;
        applied.push(memo);
      }
      complete = true;
      return true;
    } finally {
      if (!complete && this.entries === entries) {
        for (const memo of applied.reverse()) {
          if (this.entries !== entries) break;
          memo.restoreMemo(!undo);
        }
      }
    }
  }

  public startGroupRecording() {
    this.beforeWrite?.();
    if (this.phase !== 'restore' && ++this.depth === 1) {
      this.notify();
    }
  }

  public endGroupRecording() {
    this.beforeWrite?.();
    if (this.depth === 0 || --this.depth) {
      return;
    }
    const entry = this.group;
    this.group = [];
    this.groupRetired = false;
    if (entry.length) this.append(entry, this.groupOrder);
    this.notify();
    this.flush();
  }

  /** Finish an asynchronous operation as a separate step after this group. */
  public afterGroup(callback: () => void, onClear?: () => void) {
    if (this.depth || this.phase === 'restore') {
      this.waiting.push({ run: callback, cancel: onClear });
    } else {
      callback();
    }
  }

  private flush() {
    while (this.waiting.length && !this.depth && this.phase !== 'restore') {
      this.waiting.shift().run();
    }
  }

  /** @internal Give a temporary edit a place in undo order without recording
   * it in committed history. Only a new user edit invalidates redo. */
  private markInteraction(edit = false) {
    if (edit) {
      this.entries.length = this.cursor;
      this.interaction?.onPush?.();
    }
    return ++this.order;
  }

  private append(entry: Entry, order = this.markInteraction(true)) {
    this.entries.push({ entry, order });
    if (this.entries.length > this._size) this.entries.shift();
    this.cursor = this.entries.length;
  }

  /** Record a change. An empty group never evicts a step or clears redo. */
  public push(item: Memo | Memoable): Memo | undefined {
    this.beforeWrite?.();
    if (this.phase === 'restore' || !this._size || this.groupRetired) return;
    const memo = resolveMemo(item);
    if (!memo) return;
    if (this.depth) {
      if (!this.group.length) this.groupOrder = this.markInteraction(true);
      this.group.push(memo);
    } else {
      this.append(memo);
      this.notify();
    }
    return memo;
  }

  /** Remove a canceled provisional edit without replaying it. */
  public discard(memo: Memo): boolean {
    this.beforeWrite?.();
    if (this.phase === 'restore' || !memo) return false;
    const pending = this.group.indexOf(memo);
    if (pending !== -1) {
      this.group.splice(pending, 1);
      return true;
    }
    const index = this.entries.findIndex(({ entry }) =>
      Array.isArray(entry) ? entry.includes(memo) : entry === memo
    );
    if (index === -1) return false;
    const item = this.entries[index].entry;
    if (Array.isArray(item) && item.length > 1) {
      item.splice(item.indexOf(memo), 1);
    } else {
      this.entries.splice(index, 1);
      if (index < this.cursor) this.cursor--;
    }
    this.notify();
    return true;
  }

  /** Replace provisional state while preserving its position in history. */
  public replaceCurrentMemo(
    item: Memo | Memoable,
    condition: (memo: Memo) => boolean
  ): boolean {
    this.beforeWrite?.();
    if (this.phase === 'restore') return false;
    const current = this.depth
      ? this.group
      : this.entries[this.cursor - 1]?.entry;
    if (!current) return false;
    const index = Array.isArray(current)
      ? current.findIndex(condition)
      : condition(current)
        ? 0
        : -1;
    if (index < 0) return false;
    const memo = resolveMemo(item);
    if (!memo) return false;
    if (Array.isArray(current)) current[index] = memo;
    else this.entries[this.cursor - 1].entry = memo;
    this.notify();
    return true;
  }

  /** Update availability when an external restriction changes. */
  public notify() {
    eventTarget.dispatchEvent(
      new CustomEvent(Events.UNDO_STATE_CHANGED, {
        detail: { history: this },
      })
    );
  }
}

export const DefaultHistoryMemo = new HistoryMemo();
