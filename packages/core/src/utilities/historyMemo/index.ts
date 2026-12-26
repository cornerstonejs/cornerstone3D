import {
  bindTimeline,
  combineStatus,
  type Interaction,
  type ReplayStatus,
} from './bridge';
import eventTarget from '../../eventTarget';

import Events from '../../enums/Events';

export type Memo = {
  /** Optional live owners of an application step. Tools retires the entire
   * group when any of these objects is unloaded. */
  dependencies?: readonly object[];

  /**
   * Called before replay, including for every member of a group. Return false
   * for a temporary restriction, 'retired' if the original data is gone, or
   * 'superseded' if later changes outside history replaced everything that
   * this step did. History drops a retired step, a group with a retired
   * member, and a step without anything left to restore, and goes on to the
   * next one in the same call. Never mutate application data in a check.
   *
   * With `presence` this is a member of a group, and the members that replay
   * before it have not run yet. Check only what they cannot change. A create
   * or delete may record whether each object will exist in this temporary map,
   * and subsequent checks may consult it. History asks again without the map
   * right before it restores the member.
   */
  canRestore?: (undo: boolean, presence?: Map<object, boolean>) => ReplayStatus;

  /** Called once on an attempted, blocked replay. Never called for a query. */
  onBlocked?: (undo: boolean) => void;

  /**
   * This restores memo state.  It is an undo if undo is true, or a redo if it
   * is false. History calls it again with the opposite direction to take a
   * group back that could not finish, so send events from `onRestored`.
   */
  restoreMemo: (undo?: boolean) => void;

  /**
   * Called after every member of the step was restored and the position in
   * history has moved. A listener then sees the finished step. It can record
   * a new edit, but another undo or redo returns false. A step with nothing
   * left to restore is dropped, and its members that ran are told as well.
   */
  onRestored?: (undo: boolean) => void;

  /**
   * An optional function that will be called to commit any changes that have
   * occurred in a memo.  This allows recording changes that are ongoing to a memo
   * and then being able to undo them without having to record the entire state at the
   * time the memo is initially created.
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

const membersOf = (entry: Entry) => (Array.isArray(entry) ? entry : [entry]);

/** Redo runs this first, and Redo of it is Undo of the change. */
const takenBack = (memo: Memo): Memo => ({
  canRestore: (undo, presence) => {
    const status = memo.canRestore?.(!undo, presence) ?? true;
    // What cannot go back only leaves the next step to decide for itself.
    return status === 'retired' ? 'superseded' : status;
  },
  restoreMemo: (undo) => memo.restoreMemo(!undo),
  onRestored: (undo) => memo.onRestored?.(!undo),
});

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
  private entries: Entry[] = [];
  private cursor = 0;
  private depth = 0;
  private group: Memo[] = [];
  private readonly amended = new WeakSet<Memo>();
  /** Amendments from before the first step, while Redo has steps left. */
  private base: Memo[] = [];
  /** Amendments that the steps after them do not know. */
  private readonly late = new WeakSet<Memo>();
  private groupRetired = false;
  private phase: 'idle' | 'input' | 'restore' | 'notify' = 'idle';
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
      retire: (matches) => this.retire(matches),
      amend: (memo) => this.amend(memo),
      replaying: () => this.phase === 'restore',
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
    this.base = [];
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
    const own = (memo: Memo) => !this.amended.has(memo);
    const kept = this.entries.filter((entry, index) => {
      if (membersOf(entry).some((memo) => own(memo) && matches(memo))) {
        return false;
      }
      // What only came along with a step leaves without it.
      if (Array.isArray(entry))
        entry.splice(0, Infinity, ...entry.filter((memo) => !matches(memo)));
      if (index < this.cursor) cursor++;
      return true;
    });
    if (this.group.some((memo) => own(memo) && matches(memo))) {
      this.group = [];
      this.groupRetired = true;
    } else this.group = this.group.filter((memo) => !matches(memo));
    this.base = this.base.filter((memo) => !matches(memo));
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
    if (this.depth || this.phase === 'restore' || this.phase === 'notify')
      return false;
    const available = this.interaction?.available(undo);
    if (available !== undefined) return available;
    const next = this.next(undo);
    return !!next && !next.blocked;
  }

  /** Availability checks are read-only. Traversal permanently forgets an
   * obsolete step, even if an unrecorded write later recreates its value. */
  private next(undo: boolean, consume = false) {
    let index = this.cursor - Number(undo);
    const returning = undo ? [] : this.lateMembers().map(takenBack).reverse();
    while (index >= 0 && index < this.entries.length) {
      const entry = this.entries[index];
      const steps = membersOf(entry);
      const ordered = undo ? [...steps].reverse() : [...returning, ...steps];
      const presence =
        ordered.length > 1 ? new Map<object, boolean>() : undefined;
      let states: ReplayStatus[];
      try {
        states = ordered.map(
          (step) => step.canRestore?.(undo, presence) ?? true
        );
      } catch (error) {
        // One broken step must not block the others. The press that reaches it
        // reports the error and drops it.
        if (consume) {
          this.drop(index);
          throw error;
        }
        states = ['retired'];
      }
      const status = combineStatus(states);
      // Only a replay can tell that nothing is left of a group.
      if (status !== 'retired' && (status !== 'superseded' || presence)) {
        return {
          index,
          entry,
          ordered,
          blocked: ordered[states.indexOf(false)],
        };
      }
      if (consume) {
        this.drop(index);
        index = this.cursor - Number(undo);
      } else {
        index += undo ? -1 : 1;
      }
    }
  }

  /** The amendments of the current position that came after an Undo. */
  private lateMembers(): Memo[] {
    const members = this.cursor
      ? membersOf(this.entries[this.cursor - 1])
      : this.base;
    return members.filter((memo) => this.late.has(memo));
  }

  /** The next step was made without them, so Redo took them back first. */
  private forgetLate(late: readonly Memo[]) {
    if (!late.length) return;
    const rest = (memos: Memo[]) =>
      memos.filter((memo) => !late.includes(memo));
    this.base = rest(this.base);
    const latest = this.entries[this.cursor - 1];
    if (Array.isArray(latest)) this.entries[this.cursor - 1] = rest(latest);
  }

  private drop(index: number) {
    this.entries.splice(index, 1);
    if (index < this.cursor) this.cursor--;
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
    // from a restore or a history event.
    const entries = this.entries;
    const { length } = entries;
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
        const passed: Memo[] = [];
        let ordered: readonly Memo[];
        try {
          ordered = this.replay(undo, passed, condition);
        } finally {
          // A listener that records another edit moves the cursor.
          const { cursor } = this;
          this.phase = 'notify';
          if (this.entries === entries)
            this.announce(passed, ordered ?? [], undo);
          if (this.cursor !== cursor) count = 0;
        }
        if (!ordered) break;
        moved = true;
      }
    } catch (error) {
      // The list has lost the broken step.
      moved = true;
      throw error;
    } finally {
      this.phase = 'idle';
      // A press can also only find steps without an effect, and drop them.
      if (moved || (this.entries === entries && entries.length < length))
        this.notify();
      this.flush();
    }
    return moved;
  }

  /** Restore the next step that still has an effect, and move past it.
   * `passed` gets the members of the steps that had none. A change that came
   * along with such a step is taken back all the same. */
  private replay(
    undo: boolean,
    passed: Memo[],
    condition?: (item: Entry) => boolean
  ): readonly Memo[] | undefined {
    const { entries } = this;
    for (;;) {
      const next = this.next(undo, !condition);
      if (!next || (condition && !condition(next.entry))) return;
      const { index, entry, ordered, blocked } = next;
      if (blocked) {
        this.refuse(blocked, undo);
        return;
      }
      const late = undo ? [] : this.lateMembers();
      let status: ReplayStatus;
      try {
        status = this.restore(ordered, undo);
      } catch (error) {
        // restore rolls back completed members. Quarantine the entire
        // failed step so that the next command can reach independent work.
        // An observer can replace the timeline while the callback runs.
        if (this.entries === entries && entries[index] === entry)
          this.drop(index);
        throw error;
      }
      if (this.entries !== entries) return ordered;
      if (status === false) return;
      if (status !== 'retired') this.forgetLate(late);
      if (status === true) {
        this.cursor = index + Number(!undo);
        return ordered;
      }
      // The members are restored, so the older steps find their data.
      if (status !== 'retired') passed.push(...ordered);
      this.drop(index);
    }
  }

  /** All data is as it was, so a listener can record an edit. */
  private refuse(memo: Memo, undo: boolean) {
    this.phase = 'notify';
    memo.onBlocked?.(undo);
  }

  /** Restore every member or none. The checks of `next` ran on the data before
   * the first member, so ask each one again when its turn comes. */
  private restore(ordered: readonly Memo[], undo: boolean): ReplayStatus {
    const { entries } = this;
    const applied: Memo[] = [];
    const states: ReplayStatus[] = [];
    // One member that cannot go back does not keep the others from it.
    const takeBack = () => {
      const errors: unknown[] = [];
      for (const memo of applied.splice(0).reverse()) {
        if (this.entries !== entries) return;
        try {
          memo.restoreMemo(!undo);
        } catch (error) {
          errors.push(error);
        }
      }
      this.interaction?.onTakenBack?.();
      if (errors.length) throw errors[0];
    };
    try {
      for (const memo of ordered) {
        const status = memo.canRestore?.(undo) ?? true;
        if (status === false || status === 'retired') {
          takeBack();
          if (!status) this.refuse(memo, undo);
          return status;
        }
        states.push(status);
        memo.restoreMemo(undo);
        if (this.entries !== entries) return true;
        applied.push(memo);
      }
    } catch (error) {
      try {
        takeBack();
      } catch {
        // The first error tells why the step is broken.
      }
      throw error;
    }
    return combineStatus(states);
  }

  /** Observers can change permissions or clear the list. History inspects
   * both again before the next step. An observer that throws cannot undo the
   * move, so the others still hear about it first. */
  private announce(
    passed: readonly Memo[],
    ordered: readonly Memo[],
    undo: boolean
  ) {
    const { entries } = this;
    const errors: unknown[] = [];
    const tell = (callback: () => void) => {
      if (this.entries !== entries) return;
      try {
        callback();
      } catch (error) {
        errors.push(error);
      }
    };
    for (const memo of [...passed, ...ordered])
      tell(() => memo.onRestored?.(undo));
    for (const memo of ordered) {
      if (!memo.id) continue;
      tell(() =>
        eventTarget.dispatchEvent(
          new CustomEvent(undo ? Events.HISTORY_UNDO : Events.HISTORY_REDO, {
            detail: {
              isUndo: undo,
              id: memo.id,
              operationType: memo.operationType ?? 'annotation',
              memo,
            },
          })
        )
      );
    }
    if (errors.length) throw errors[0];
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
    if (entry.length) this.insert(entry);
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

  /** A new edit ends redo, also as the first member of a group. */
  private endRedo() {
    for (const memo of this.lateMembers()) this.late.delete(memo);
    this.base = [];
    this.entries.length = this.cursor;
    this.interaction?.onPush?.();
  }

  private insert(entry: Entry) {
    this.entries.push(entry);
    if (this.entries.length > this._size) this.entries.shift();
    this.cursor = this.entries.length;
  }

  /** Add a change that nobody can see to the latest step, such as another
   * layer for the same voxels. Undo of that step then also takes it back, and
   * the older steps find their data where they left it. Without a step there
   * is nothing to protect. The undone steps do not know the new place, so Redo
   * takes the change back before it goes on. */
  private amend(memo: Memo) {
    if (this.phase === 'restore' || this.groupRetired) return;
    this.amended.add(memo);
    if (this.group.length) {
      this.group.push(memo);
      return;
    }
    const latest = this.cursor - 1;
    const hasRedo = this.cursor < this.entries.length;
    if (hasRedo) this.late.add(memo);
    if (latest >= 0)
      this.entries[latest] = [...membersOf(this.entries[latest]), memo];
    else if (hasRedo) this.base.push(memo);
  }

  /** Record a change. An empty group never evicts a step or clears redo. */
  public push(item: Memo | Memoable): Memo | undefined {
    this.beforeWrite?.();
    if (this.phase === 'restore' || !this._size || this.groupRetired) return;
    const memo = resolveMemo(item);
    if (!memo) return;
    if (this.depth) {
      if (!this.group.length) this.endRedo();
      this.group.push(memo);
    } else {
      this.endRedo();
      this.insert(memo);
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
    const index = this.entries.findIndex((entry) =>
      Array.isArray(entry) ? entry.includes(memo) : entry === memo
    );
    if (index === -1) return false;
    const item = this.entries[index];
    if (Array.isArray(item) && item.length > 1) {
      item.splice(item.indexOf(memo), 1);
    } else {
      this.drop(index);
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
    const current = this.depth ? this.group : this.entries[this.cursor - 1];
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
    else this.entries[this.cursor - 1] = memo;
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
