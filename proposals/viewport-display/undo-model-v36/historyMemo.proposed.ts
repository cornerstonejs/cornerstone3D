import eventTarget from './eventTarget.ts';
import { asArray } from './asArray.ts';

// Define Events from tools package
// Note: We can't directly import from tools package due to circular dependency
const Events = {
  HISTORY_UNDO: 'CORNERSTONE_TOOLS_HISTORY_UNDO',
  HISTORY_REDO: 'CORNERSTONE_TOOLS_HISTORY_REDO',
};

let nextOrder = 0;
let lastPushOrder = -1;

export type HistoryStep = { item: Memo | Memo[]; order: number };

export type ActiveStep = { memos: Memo[]; verdicts: Map<string, boolean> };

let activeStep: ActiveStep | undefined;

/**
 * A number from the counter that orders every step of every history, for a
 * step that the library keeps outside the histories, such as a step of a
 * preview.
 */
export function takeOrder(): number {
  return nextOrder++;
}

/**
 * The number of the newest push on any history. A step undone before it can
 * no longer be redone.
 */
export function getLastPushOrder(): number {
  return lastPushOrder;
}

/**
 * The step whose memos are being applied by an undo or a redo, with a
 * place for the checks that are made once for the whole step. Undefined
 * outside an undo or a redo.
 */
export function getActiveStep(): ActiveStep | undefined {
  return activeStep;
}

function canRestoreStep(item: Memo | Memo[] | undefined): boolean {
  return asArray(item).every((memo) => memo?.canRestore?.() !== false);
}

export type Memo = {
  canRestore?: () => boolean;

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

/**
 * historyMemo is a set of history of memos of tool state.  That is, it remembers
 * what has been applied to various images.
 */

export class HistoryMemo {
  public readonly label;

  private _size;
  private position = -1;
  private redoAvailable = 0;
  private undoAvailable = 0;
  private ring = new Array<Memo | Memo[]>();
  private orders = new Array<number>();
  private isRecordingGrouped = false;
  private hasGroupItem = false;

  /**
   * Asked first by undo() and redo(), also on a direct call. The library sets
   * it, so that a gesture in progress takes the key as it does in
   * collections.undo and redo. It answers true when the history must not
   * move.
   */
  public beforeMove?: (direction: 'undo' | 'redo', history: HistoryMemo) => boolean;

  /**
   * Asked first by canUndo and canRedo. The library sets it, so that they
   * answer what undo() and redo() would do, a held button, a drawing, a
   * preview and a held step included (UNDO37B in run.ts, D5).
   */
  public beforeCanMove?: (direction: 'undo' | 'redo', history: HistoryMemo) => boolean;

  /**
   * Asked after a group ends, also on a direct call. The library sets it, so
   * that a write that waited for the group, such as a job that ended while
   * an app's group was open, lands then as a step of its own (UNDO37B in
   * run.ts, D5: an app groups on DefaultHistoryMemo, as in 5.x).
   */
  public afterGroupEnds?: (history: HistoryMemo) => void;

  constructor(label = 'Tools', size = 50) {
    this.label = label;
    this._size = size;
  }

  /** The number of items that can be stored in the history */
  public get size() {
    return this._size;
  }

  /** Sets the size, clearing all history elements */
  public set size(newSize: number) {
    this.ring = new Array<Memo>(newSize);
    this.orders = new Array<number>(newSize);
    this.isRecordingGrouped = false;
    this._size = newSize;
    this.position = -1;
    this.redoAvailable = 0;
    this.undoAvailable = 0;
  }

  public get canUndo() {
    if (this.beforeCanMove) {
      return this.beforeCanMove('undo', this);
    }

    return this.undoAvailable > 0 && canRestoreStep(this.ring[this.position]);
  }

  public get canRedo() {
    if (this.beforeCanMove) {
      return this.beforeCanMove('redo', this);
    }

    const step = this.redoStep;

    return Boolean(step) && canRestoreStep(step.item);
  }

  /**
   * Whether a group is open, so that the library can hold a write that comes
   * from outside the group's gesture until the group ends.
   */
  public get isGroupOpen(): boolean {
    return this.isRecordingGrouped;
  }

  public get undoStep(): HistoryStep | undefined {
    if (this.undoAvailable === 0) {
      return undefined;
    }

    return { item: this.ring[this.position], order: this.orders[this.position] };
  }

  public get redoStep(): HistoryStep | undefined {
    const next = (this.position + 1) % this.size;

    if (this.redoAvailable === 0 || this.orders[next] < lastPushOrder) {
      return undefined;
    }

    return { item: this.ring[next], order: this.orders[next] };
  }

  /**
   * Undoes up to the given number of items off the ring.
   * If one is a group (array) item it will undo every item inside
   */
  public undo(items = 1) {
    if (this.isRecordingGrouped) {
      this.endGroupRecording();
    }

    if (this.beforeMove?.('undo', this)) {
      return;
    }

    while (items > 0 && this.undoAvailable > 0) {
      const item = this.ring[this.position];

      if (!canRestoreStep(item)) {
        return;
      }

      activeStep = { memos: [...asArray(item)], verdicts: new Map() };

      try {
        for (const subitem of asArray(item).reverse()) {
          subitem.restoreMemo(true);
          this.dispatchHistoryEvent({ item: subitem, isUndo: true });
        }
      } finally {
        activeStep = undefined;
      }
      this.orders[this.position] = nextOrder++;
      items--;
      this.redoAvailable++;
      this.undoAvailable--;
      this.position = (this.position - 1 + this.size) % this.size;
    }
  }

  /**
   * Undoes if the condition is met for the current item
   * @param condition - Function that evaluates if the undo should be performed
   * @returns True if an undo was performed, false otherwise
   */
  public undoIf(condition: (item: Memo | Memo[]) => boolean): boolean {
    if (this.undoAvailable > 0 && condition(this.ring[this.position])) {
      const before = this.undoAvailable;

      this.undo();

      return this.undoAvailable < before;
    }
    return false;
  }

  /**
   * If item has an id, dispatches a undo or redo event.
   * @param args.item memo with id and operation type
   * @param args.isUndo true if it is for undo and false if it is for redo
   */
  private dispatchHistoryEvent({ item, isUndo }) {
    if (item.id) {
      eventTarget.dispatchEvent(
        new CustomEvent(isUndo ? Events.HISTORY_UNDO : Events.HISTORY_REDO, {
          detail: {
            isUndo,
            id: item.id,
            operationType: item.operationType || 'annotation',
            memo: item,
          },
        })
      );
    }
  }

  /**
   * Redoes up to the given number of items, adding them to the top of the ring.
   * If one is a group (array) item it will redo every item inside
   */
  public redo(items = 1) {
    if (this.isRecordingGrouped) {
      this.endGroupRecording();
    }

    if (this.beforeMove?.('redo', this)) {
      return;
    }

    if (this.redoAvailable > 0 && !this.redoStep) {
      this.redoAvailable = 0;
    }

    while (items > 0 && this.redoAvailable > 0) {
      const newPosition = (this.position + 1) % this.size;
      const item = this.ring[newPosition];

      if (!canRestoreStep(item)) {
        return;
      }

      activeStep = { memos: [...asArray(item)], verdicts: new Map() };

      try {
        for (const subitem of asArray(item).reverse()) {
          subitem.restoreMemo(false);
          this.dispatchHistoryEvent({ item: subitem, isUndo: false });
        }
      } finally {
        activeStep = undefined;
      }
      this.orders[newPosition] = nextOrder++;
      items--;
      this.position = newPosition;
      this.undoAvailable++;
      this.redoAvailable--;
    }
  }

  /**  initializes an array for the group item */
  private initializeGroupItem() {
    this.redoAvailable = 0;
    if (this.undoAvailable < this._size) {
      this.undoAvailable++;
    }
    this.position = (this.position + 1) % this._size;
    this.ring[this.position] = [];
    this.orders[this.position] = nextOrder++;
  }

  /**
   * Starts a group recording, so that with a single undo you can undo multiple actions that are related to each other.
   * Requires endGroupRecording to be called after the group action is done.
   */
  public startGroupRecording() {
    this.isRecordingGrouped = true;
    this.hasGroupItem = false;
  }

  /**
   * Ends a group recording. Must be called after the group action is
   * finished. A group takes its place in the ring at its first step, so a
   * group that ends with no step leaves the ring, and redo, as they were.
   */
  public endGroupRecording() {
    this.isRecordingGrouped = false;
    this.hasGroupItem = false;
    this.afterGroupEnds?.(this);
  }

  /** Add grouped items to the ring. If the current item is not a array, it will generate a new array. Otherwise it will push to the current array */
  private pushGrouped(memo: Memo) {
    if (!this.hasGroupItem) {
      this.initializeGroupItem();
      this.hasGroupItem = true;
    }

    const lastMemo = this.ring[this.position];
    if (Array.isArray(lastMemo)) {
      lastMemo.push(memo);
      return memo;
    }

    throw new Error('Last item should be an array for grouped memos.');
  }

  /**
   * Pushes a new memo onto the ring.  This will remove all redoable items
   * from the ring if a memo was pushed.  Ignores undefined or null items.
   */
  public push(item: Memo | Memoable) {
    if (!item) {
      // No-op for not provided items
      return;
    }
    const memo = (item as Memo).restoreMemo
      ? (item as Memo)
      : (item as Memoable).createMemo?.();
    if (!memo) {
      return;
    }

    lastPushOrder = nextOrder++;

    if (this.isRecordingGrouped) {
      return this.pushGrouped(memo);
    }

    this.redoAvailable = 0;
    if (this.undoAvailable < this._size) {
      this.undoAvailable++;
    }
    this.position = (this.position + 1) % this._size;
    this.ring[this.position] = memo;
    this.orders[this.position] = nextOrder++;
    return memo;
  }

  /**
   * Replaces a memo in the current undo item while preserving its position in
   * history. This is useful when an operation starts with a provisional memo
   * and later replaces the affected state as part of committing that operation.
   *
   * @param item - The replacement memo.
   * @param condition - Identifies the provisional memo to replace.
   * @returns True when a matching current memo was replaced.
   */
  public replaceCurrentMemo(
    item: Memo | Memoable,
    condition: (memo: Memo) => boolean
  ): boolean {
    if (!item || this.undoAvailable === 0) {
      return false;
    }

    const currentItem = this.ring[this.position];
    const currentMemos = asArray(currentItem);
    const memoIndex = currentMemos.findIndex(condition);

    if (memoIndex === -1) {
      return false;
    }

    const memo = (item as Memo).restoreMemo
      ? (item as Memo)
      : (item as Memoable).createMemo?.();
    if (!memo) {
      return false;
    }

    if (Array.isArray(currentItem)) {
      currentItem[memoIndex] = memo;
    } else {
      this.ring[this.position] = memo;
    }

    return true;
  }
}

/**
 * The default HistoryMemo is a shared history state that can be used for
 * any undo/redo memo items.
 */
const DefaultHistoryMemo = new HistoryMemo();

export { DefaultHistoryMemo };
