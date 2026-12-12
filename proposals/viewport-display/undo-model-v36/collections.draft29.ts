import { HistoryMemo } from './historyMemo.v19.ts';
import type { Memo, Memoable, HistoryStep } from './historyMemo.v19.ts';
import { asArray } from './asArray.ts';

type Mode = 'edit' | 'view' | 'hidden';

type Change = { id: string; segmentIndex?: number };

type Refusal = { reason: 'itemLocked' | 'collectionLocked' | 'view' | 'hidden'; id?: string; segmentIndex?: number };

type RefusedDetail = Refusal & { collectionId?: string; viewportId?: string };

type Step = Memo & { collectionId?: string; changes?: Change[] };

type Environment = {
  pageHistory: HistoryMemo;
  isLocked: (collectionId: string) => boolean;
  isItemLocked: (id: string, segmentIndex?: number) => boolean;
  getCollectionMode: (viewportId: string, collectionId: string) => Mode;
  fireRefused: (detail: RefusedDetail) => void;
  takeBackPreview: () => boolean;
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

  function guard(collectionId: string | undefined, changes: Change[], viewportId?: string): boolean {
    const refusal = getRefusal(collectionId, changes, viewportId);

    if (refusal) {
      environment.fireRefused({ ...refusal, collectionId, viewportId });
    }

    return refusal === undefined;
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

    if (environment.takeBackPreview() && direction === 'undo') {
      return true;
    }

    const asked = getHistoriesFor({ viewportId, collectionId });

    asked.forEach((history) => history.endGroupRecording());

    const next = asked
      .map((history) => ({ history, step: history[nextStepOf[direction]] }))
      .filter(({ step }) => step)
      .sort((a, b) => b.step.order - a.step.order);
    const applicable = next.find(({ step }) => canApply(step, viewportId));

    if (applicable) {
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
    if (collectionId === 'default') {
      clearHistory(DefaultHistoryMemo);
      return;
    }

    histories.delete(collectionId);
  }

  function removeAll(): void {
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
