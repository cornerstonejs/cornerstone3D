import { HistoryMemo } from './historyMemo.v19.ts';
import type { Memo, Memoable, HistoryStep } from './historyMemo.v19.ts';
import { asArray } from './asArray.ts';

type Mode = 'edit' | 'view' | 'hidden';

type Change = { id: string; segmentIndex?: number };

type Refusal = { reason: 'itemLocked' | 'collectionLocked' | 'view' | 'hidden'; id?: string; segmentIndex?: number };

type RefusedDetail = Refusal & { collectionId?: string; viewportId?: string };

type Step = Memo & { collectionId?: string; changes?: Change[] };

type Preview = 'stops' | 'passes';

type Environment = {
  pageHistory: HistoryMemo;
  isLocked: (collectionId: string) => boolean;
  isItemLocked: (id: string, segmentIndex?: number) => boolean;
  getCollectionMode: (viewportId: string, collectionId: string) => Mode;
  fireRefused: (detail: RefusedDetail) => void;
  getShownPreview: (caller: Caller) => Preview | undefined;
  takeBackPreview: (caller: Caller) => boolean;
  moveGesture: (direction: Direction, caller: Caller) => boolean | undefined;
  canMoveGesture: (direction: Direction, caller: Caller) => boolean | undefined;
  pushPendingSteps: () => void;
  beforeChange?: (collectionId?: string, changes?: Change[]) => void;
  beforeUnload?: (collectionId?: string) => void;
};

type Caller = { viewportId?: string; collectionId?: string };

type Direction = 'undo' | 'redo';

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

  function getHistory(collectionId = 'default'): HistoryMemo {
    if (collectionId === 'default') {
      return DefaultHistoryMemo;
    }

    if (!histories.has(collectionId)) {
      histories.set(collectionId, new HistoryMemo(collectionId, DefaultHistoryMemo.size));
    }

    return histories.get(collectionId);
  }

  function getHistories(): HistoryMemo[] {
    return [DefaultHistoryMemo, ...histories.values()];
  }

  function getRefusal(collectionId: string | undefined, changes: Change[], viewportId?: string): Refusal | undefined {
    const locked = changes.find(({ id, segmentIndex }) => environment.isItemLocked(id, segmentIndex));

    if (locked) {
      return { reason: 'itemLocked', ...locked };
    }

    if (collectionId === undefined) {
      return undefined;
    }

    if (environment.isLocked(collectionId)) {
      return { reason: 'collectionLocked' };
    }

    const mode = viewportId === undefined ? 'edit' : environment.getCollectionMode(viewportId, collectionId);

    return mode === 'edit' ? undefined : { reason: mode };
  }

  function canChange(collectionId: string | undefined, changes: Change[], viewportId?: string): boolean {
    return getRefusal(collectionId, changes, viewportId) === undefined;
  }

  /**
   * Ends the preview that is shown before a change, through beforeChange.
   * The open group is set aside while the preview ends, so that an accept is
   * a step of its own, before the group's first step, and not a part of the
   * group.
   */
  function endPreview(collectionId: string | undefined, changes?: Change[]): void {
    const group = openGroup;

    openGroup = undefined;
    environment.beforeChange?.(collectionId, changes);
    openGroup = group;
  }

  function guard(collectionId: string | undefined, changes: Change[], viewportId?: string): boolean {
    const refusal = getRefusal(collectionId, changes, viewportId);

    if (refusal) {
      environment.fireRefused({ ...refusal, collectionId, viewportId });
      return false;
    }

    endPreview(collectionId, changes);

    return true;
  }

  function getStepRefusal(step: Step, viewportId?: string): Refusal | undefined {
    return getRefusal(step.collectionId, step.changes ?? [], viewportId);
  }

  function push(item: Step | Memoable | null | undefined): void {
    const step: Step | undefined = (item as Step)?.restoreMemo ? (item as Step) : (item as Memoable)?.createMemo?.();

    if (!step) {
      return;
    }

    const history = getHistory(step.collectionId);

    step.canRestore = () => getStepRefusal(step) === undefined;

    endPreview(step.collectionId, step.changes);

    if (openGroup && !openGroup.has(history)) {
      history.startGroupRecording();
      openGroup.add(history);
    }

    history.push(step);
  }

  function startGroupRecording(): void {
    endGroupRecording();
    openGroup = new Set();
  }

  function endGroupRecording(): void {
    openGroup?.forEach((history) => history.endGroupRecording());
    openGroup = undefined;
  }

  function getHistoriesFor({ viewportId, collectionId }: Caller): HistoryMemo[] {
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

  function canApply(step: HistoryStep | undefined, viewportId?: string): boolean {
    return Boolean(step) && asArray(step.item).every((memo) => getStepRefusal(memo, viewportId) === undefined);
  }

  function refuse(step: HistoryStep, viewportId?: string): void {
    const memo = asArray(step.item).find((each) => getStepRefusal(each, viewportId));

    environment.fireRefused({ ...getStepRefusal(memo, viewportId), collectionId: memo.collectionId, viewportId });
  }

  function move(direction: Direction, { viewportId, collectionId }: Caller): boolean {
    endGroupRecording();
    getHistoriesFor({ viewportId, collectionId }).forEach((history) => history.endGroupRecording());

    const gesture = environment.moveGesture(direction, { viewportId, collectionId });

    if (gesture !== undefined) {
      return gesture;
    }

    environment.pushPendingSteps();

    const preview = environment.getShownPreview({ viewportId, collectionId });

    if (direction === 'undo' && preview) {
      environment.takeBackPreview({ viewportId, collectionId });

      if (preview === 'stops') {
        return true;
      }
    }

    const next = getHistoriesFor({ viewportId, collectionId })
      .map((history) => ({ history, step: history[nextStepOf[direction]] }))
      .filter(({ step }) => step)
      .sort((a, b) => b.step.order - a.step.order);
    const applicable = next.find(({ step }) => canApply(step, viewportId));

    if (applicable) {
      if (direction === 'redo' && preview) {
        environment.takeBackPreview({ viewportId, collectionId });
      }

      applicable.history[direction]();
      return true;
    }

    if (next.length) {
      refuse(next[0].step, viewportId);
    }

    return false;
  }

  function undo(caller: Caller = {}): boolean {
    return move('undo', caller);
  }

  function redo(caller: Caller = {}): boolean {
    return move('redo', caller);
  }

  function canMove(direction: Direction, { viewportId, collectionId }: Caller): boolean {
    const gesture = environment.canMoveGesture(direction, { viewportId, collectionId });

    if (gesture !== undefined) {
      return gesture;
    }

    if (direction === 'undo' && environment.getShownPreview({ viewportId, collectionId }) === 'stops') {
      return true;
    }

    return getHistoriesFor({ viewportId, collectionId }).some((history) =>
      canApply(history[nextStepOf[direction]], viewportId)
    );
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

    if (collectionId === 'default') {
      clearHistory(DefaultHistoryMemo);
      return;
    }

    histories.delete(collectionId);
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
    undo,
    redo,
    canUndo,
    canRedo,
    remove,
    removeAll,
    getHistory,
  };
}
