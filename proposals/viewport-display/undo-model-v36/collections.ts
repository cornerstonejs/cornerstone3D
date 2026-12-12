import { HistoryMemo } from './historyMemo.proposed.ts';
import type { Memo, Memoable, HistoryStep } from './historyMemo.proposed.ts';
import { asArray } from './asArray.ts';

type Mode = 'edit' | 'view' | 'hidden';

type Change = { id: string; segmentIndex?: number };

type Refusal = { reason: 'itemLocked' | 'locked' | 'collectionLocked' | 'view' | 'hidden' | 'previewShown'; id?: string; segmentIndex?: number };

type RefusedDetail = Refusal & { collectionId?: string; viewportId?: string };

/**
 * A step may also be held by the library, as a locked step is: hold answers
 * the refusal while the step must wait. The accept of a preview is held
 * while a viewport it would take to another slice shows the user's preview
 * there (ATTACK33B_FIX in run.ts).
 */
type Step = Memo & { collectionId?: string; changes?: Change[]; hold?: () => Refusal | undefined };

type Caller = { viewportId?: string; collectionId?: string };

type Direction = 'undo' | 'redo';

type PreviewMove = { order: number; allowed: boolean; apply: () => boolean };

type Locks = {
  isLocked: (collectionId: string) => boolean;
  isItemLocked: (id: string, segmentIndex?: number) => boolean;
};

type Environment = {
  pageHistory: HistoryMemo;
  isLocked: (collectionId: string) => boolean;
  isItemLocked: (id: string, segmentIndex?: number) => boolean;
  stepLocks?: Locks;
  getCollectionMode: (viewportId: string, collectionId: string) => Mode;
  fireRefused: (detail: RefusedDetail) => void;
  isButtonHeld: () => boolean;
  moveDrawing: (direction: Direction, caller: Caller, step?: HistoryStep) => boolean | undefined;
  canMoveDrawing: (direction: Direction, caller: Caller, step?: HistoryStep) => boolean | undefined;
  takeBackHover: (caller: Caller) => void;
  getPreviewMove: (direction: Direction, caller: Caller) => PreviewMove | undefined;
  redoEnded: (order: number) => boolean;
  takeBackUntouched: (caller: Caller) => void;
  beforeUnload?: (collectionId?: string) => void;
  endsMoveOnThrow?: boolean;
  oneList?: boolean;
  directMoves?: boolean;
  lockedReason?: 'locked';
  removeEmptiesList?: boolean;
};

const nextStepOf = { undo: 'undoStep', redo: 'redoStep' } as const;

/**
 * The lock and undo rules of section 2.4, over the copy of core's HistoryMemo
 * that has the proposed additions. Each inner function is a sketch of the
 * proposal.
 */
export function createCollections(environment: Environment) {
  const DefaultHistoryMemo = environment.pageHistory;
  const histories = new Map<string, HistoryMemo>();
  let openGroup: Set<HistoryMemo> | undefined;
  let moving = false;
  let lastMove = false;
  const waitingForGroup: (() => void)[] = [];

  DefaultHistoryMemo.beforeMove = (direction) => beforeDirectMove(direction, DefaultHistoryMemo);

  if (environment.directMoves) {
    DefaultHistoryMemo.beforeCanMove = (direction) => canMove(direction, {});
    DefaultHistoryMemo.afterGroupEnds = () => landWaiting();
  }

  function getHistory(collectionId = 'default'): HistoryMemo {
    if (collectionId === 'default' || environment.oneList) {
      return DefaultHistoryMemo;
    }

    if (!histories.has(collectionId)) {
      const history = new HistoryMemo(collectionId, DefaultHistoryMemo.size);

      history.beforeMove = (direction) => beforeDirectMove(direction, history);
      histories.set(collectionId, history);
    }

    return histories.get(collectionId);
  }

  function getHistories(): HistoryMemo[] {
    return [DefaultHistoryMemo, ...histories.values()];
  }

  /**
   * The refusal of a change, from the given locks: every lock for the gate
   * of a write, and for a step only the locks that hold a step, when the
   * library tells them apart (LOCKS37C in run.ts, R84: only a lock that code
   * set holds an undo or a redo step).
   */
  function getRefusal(collectionId: string | undefined, changes: Change[], viewportId?: string, locks: Locks = environment): Refusal | undefined {
    const locked = changes.find(({ id, segmentIndex }) => locks.isItemLocked(id, segmentIndex));

    if (locked) {
      return { reason: environment.lockedReason ?? 'itemLocked', ...locked };
    }

    if (collectionId === undefined) {
      return undefined;
    }

    if (locks.isLocked(collectionId)) {
      return { reason: 'collectionLocked' };
    }

    const mode = viewportId === undefined ? 'edit' : environment.getCollectionMode(viewportId, collectionId);

    return mode === 'edit' ? undefined : { reason: mode };
  }

  function canChange(collectionId: string | undefined, changes: Change[], viewportId?: string): boolean {
    return getRefusal(collectionId, changes, viewportId) === undefined;
  }

  function guard(collectionId: string | undefined, changes: Change[], viewportId?: string): boolean {
    const refusal = getRefusal(collectionId, changes, viewportId);

    if (refusal) {
      environment.fireRefused({ ...refusal, collectionId, viewportId });
      return false;
    }

    return true;
  }

  /**
   * The refusal of a step's undo or redo: the locks that hold a step, then
   * the library's own hold of the step.
   */
  function getStepRefusal(step: Step, viewportId?: string): Refusal | undefined {
    return getRefusal(step.collectionId, step.changes ?? [], viewportId, environment.stepLocks ?? environment) ?? step.hold?.();
  }

  function push(item: Step | Memoable | null | undefined): void {
    const step: Step | undefined = (item as Step)?.restoreMemo ? (item as Step) : (item as Memoable)?.createMemo?.();

    if (!step) {
      return;
    }

    const history = getHistory(step.collectionId);

    step.canRestore = () => getStepRefusal(step) === undefined;

    if (openGroup && !openGroup.has(history)) {
      history.startGroupRecording();
      openGroup.add(history);
    }

    history.push(step);
  }

  function startGroupRecording(): void {
    endGroupRecording();
    openGroup = new Set();

    if (environment.oneList) {
      openGroup.add(DefaultHistoryMemo);
      DefaultHistoryMemo.startGroupRecording();
    }
  }

  function endGroupRecording(): void {
    openGroup?.forEach((history) => history.endGroupRecording());
    openGroup = undefined;
    landWaiting();
  }

  /**
   * The writes that waited for the open group, each as a step of its own.
   */
  function landWaiting(): void {
    waitingForGroup.splice(0).forEach((land) => land());
  }

  /**
   * Whether a group is open, so that a write that comes in from outside the
   * gesture of the group, such as a job that ends, would join it. With
   * direct moves an app opens its group on DefaultHistoryMemo, as in 5.x,
   * so core's group is the one asked.
   */
  function isGroupOpen(): boolean {
    return environment.directMoves ? DefaultHistoryMemo.isGroupOpen : openGroup !== undefined;
  }

  /**
   * Runs the given write when the open group ends, as a step of its own; at
   * once when no group is open.
   */
  function afterGroup(land: () => void): void {
    if (!isGroupOpen()) {
      land();
      return;
    }

    waitingForGroup.push(land);
  }

  function getHistoriesFor({ viewportId, collectionId }: Caller): HistoryMemo[] {
    if (environment.oneList) {
      return [DefaultHistoryMemo];
    }

    if (collectionId !== undefined) {
      return [getHistory(collectionId)];
    }

    if (viewportId === undefined) {
      return getHistories();
    }

    return getHistories().filter(
      (history) =>
        history === DefaultHistoryMemo ||
        environment.getCollectionMode(viewportId, history.label) === 'edit'
    );
  }

  /**
   * The viewport whose record a move asks for a step. With one list no
   * viewport is asked: only the locks, and the library's holds, keep a step.
   */
  function askedViewport(viewportId?: string): string | undefined {
    return environment.oneList ? undefined : viewportId;
  }

  function canApply(step: HistoryStep | undefined, viewportId?: string): boolean {
    return Boolean(step) && asArray(step.item).every((memo) => getStepRefusal(memo, askedViewport(viewportId)) === undefined);
  }

  function refuse(step: HistoryStep, viewportId?: string): void {
    const memo = asArray(step.item).find((each) => getStepRefusal(each, askedViewport(viewportId)));

    environment.fireRefused({ ...getStepRefusal(memo, askedViewport(viewportId)), collectionId: memo.collectionId, viewportId });
  }

  /**
   * What takes Ctrl+Z or Ctrl+Y before the given step of a history. Nothing
   * moves while a mouse button is held. A drawing in progress that the
   * caller reaches takes both keys, and nothing else moves until it is
   * completed or cancelled. The brush's hover preview is taken back on the
   * way. Then the newer of the caller's preview step and the given step goes
   * first. New work of the user after the step was undone ended its redo;
   * otherwise a redo first takes back what the library shows and the user
   * did not touch. It answers undefined when the step goes ahead.
   */
  function takeTheKey(direction: Direction, caller: Caller, step: HistoryStep | undefined): boolean | undefined {
    if (environment.isButtonHeld()) {
      return false;
    }

    const drawing = environment.moveDrawing(direction, caller, step);

    if (drawing !== undefined) {
      return drawing;
    }

    environment.takeBackHover(caller);

    const preview = environment.getPreviewMove(direction, caller);

    if (preview && (!step || preview.order > step.order)) {
      return preview.apply();
    }

    if (step && direction === 'redo') {
      if (environment.redoEnded(step.order)) {
        return false;
      }

      environment.takeBackUntouched(caller);
    }

    return undefined;
  }

  /**
   * What core's undo() and redo() ask first, through the hook beforeMove, on
   * a direct call such as DefaultHistoryMemo.undo(). It answers true when the
   * history must not apply its own step. Inside move it answers false: the
   * step was chosen there, for the caller that move was given. With direct
   * moves the direct call is the key itself: the hook makes the whole move,
   * with no pane, as the one list wants, so it honours the locks of a step
   * that an app pushed on DefaultHistoryMemo, and fires the refusal of a
   * held step; core then applies nothing of its own.
   */
  function beforeDirectMove(direction: Direction, history: HistoryMemo): boolean {
    if (moving) {
      return false;
    }

    if (environment.directMoves) {
      lastMove = move(direction, {});
      return true;
    }

    const step = history[nextStepOf[direction]];

    return takeTheKey(direction, {}, canApply(step) ? step : undefined) !== undefined;
  }

  /**
   * Ctrl+Z or Ctrl+Y of a caller. A click that the library holds for its
   * double-click test was handed on before, by the library's one listener on
   * the window, at the key's keydown.
   */
  function move(direction: Direction, caller: Caller): boolean {
    if (environment.isButtonHeld()) {
      return false;
    }

    endGroupRecording();
    getHistoriesFor(caller).forEach((history) => history.endGroupRecording());

    const next = getHistoriesFor(caller)
      .map((history) => ({ history, step: history[nextStepOf[direction]] }))
      .filter(({ step }) => step)
      .sort((a, b) => b.step.order - a.step.order);
    const applicable = next.find(({ step }) => canApply(step, caller.viewportId));
    const taken = takeTheKey(direction, caller, applicable?.step);

    if (taken !== undefined) {
      return taken;
    }

    if (applicable) {
      moving = true;

      if (environment.endsMoveOnThrow) {
        try {
          applicable.history[direction]();
        } finally {
          moving = false;
        }
      } else {
        applicable.history[direction]();
        moving = false;
      }

      return true;
    }

    if (next.length) {
      refuse(next[0].step, caller.viewportId);
    }

    return false;
  }

  function undo(caller: Caller = {}): boolean {
    return move('undo', caller);
  }

  function redo(caller: Caller = {}): boolean {
    return move('redo', caller);
  }

  function canMove(direction: Direction, caller: Caller): boolean {
    if (environment.isButtonHeld()) {
      return false;
    }

    const step = getHistoriesFor(caller)
      .map((history) => history[nextStepOf[direction]])
      .filter((each) => canApply(each, caller.viewportId))
      .sort((a, b) => b.order - a.order)[0];
    const drawing = environment.canMoveDrawing(direction, caller, step);

    if (drawing !== undefined) {
      return drawing;
    }

    const preview = environment.getPreviewMove(direction, caller);

    if (preview && (!step || preview.order > step.order)) {
      return preview.allowed;
    }

    if (step && direction === 'redo' && environment.redoEnded(step.order)) {
      return false;
    }

    return Boolean(step);
  }

  function canUndo(caller: Caller = {}): boolean {
    return canMove('undo', caller);
  }

  function canRedo(caller: Caller = {}): boolean {
    return canMove('redo', caller);
  }

  function clearHistory(history: HistoryMemo): void {
    history.size = history.size;
  }

  function remove(collectionId: string): void {
    environment.beforeUnload?.(collectionId);

    if (collectionId === 'default' || environment.removeEmptiesList) {
      clearHistory(DefaultHistoryMemo);
      return;
    }

    histories.delete(collectionId);
  }

  /**
   * Whether the last direct DefaultHistoryMemo.undo() or redo() did
   * something, which core's call does not return; the model reads it.
   */
  function lastDirectMove(): boolean {
    return lastMove;
  }

  function removeAll(): void {
    environment.beforeUnload?.();
    histories.clear();
    clearHistory(DefaultHistoryMemo);
  }

  return {
    canChange,
    guard,
    push,
    startGroupRecording,
    endGroupRecording,
    isGroupOpen,
    afterGroup,
    undo,
    redo,
    canUndo,
    canRedo,
    remove,
    removeAll,
    getHistory,
    lastDirectMove,
  };
}
