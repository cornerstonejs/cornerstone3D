import { timelineOf } from '../../src/utilities/historyMemo/bridge';
import { HistoryMemo } from '../../src/utilities/historyMemo';

import { describe, it, expect } from '@jest/globals';

let state = {
  testState: 0,
  createMemo: () => createMemo(state.testState),
};

function createMemo(rememberState) {
  return {
    restoreMemo: () => {
      const currentState = state.testState;
      state.testState = rememberState;
      rememberState = currentState;
    },
  };
}

let historyMemo;
beforeEach(() => {
  historyMemo = new HistoryMemo();
});

describe('HistoryMemo', function () {
  it('settles deferred edits after the outer group or cancels them on clear', () => {
    const calls = [];
    const enqueue = () =>
      historyMemo.afterGroup(
        () => calls.push('edit'),
        () => calls.push('cancel')
      );
    historyMemo.startGroupRecording();
    historyMemo.startGroupRecording();
    enqueue();
    historyMemo.endGroupRecording();
    expect(calls).toEqual([]);
    historyMemo.endGroupRecording();
    expect(calls).toEqual(['edit']);
    historyMemo.startGroupRecording();
    enqueue();
    historyMemo.clear();
    historyMemo.endGroupRecording();
    expect(calls).toEqual(['edit', 'cancel']);
  });

  it('abandons remaining callbacks when a listener clears the history being replayed', () => {
    const calls = [];
    historyMemo.startGroupRecording();
    historyMemo.push({ restoreMemo: () => calls.push('old read') });
    historyMemo.push({
      restoreMemo: () => {
        calls.push('close read');
        historyMemo.clear();
      },
    });
    historyMemo.endGroupRecording();
    expect(historyMemo.undo()).toBe(true);
    expect(calls).toEqual(['close read']);
    expect(historyMemo.canUndo).toBe(false);
    expect(historyMemo.canRedo).toBe(false);
  });

  it('rechecks an edit if cancelling a prediction changes access just before restore', () => {
    let open = true;
    let changes = 0;
    timelineOf(historyMemo).connect({
      available: () => undefined,
      move: () => undefined,
      beforeRestore: () => {
        open = false;
      },
    });
    historyMemo.push({ canRestore: () => open, restoreMemo: () => changes++ });
    expect(historyMemo.undo()).toBe(false);
    expect(changes).toBe(0);
    open = true;
    expect(historyMemo.canUndo).toBe(true);
  });

  it('remembers state changes', () => {
    historyMemo.push(state);
    state.testState = 1;

    historyMemo.undo();
    expect(state.testState).toBe(0);
    historyMemo.redo();
    expect(state.testState).toBe(1);
  });

  it('tracks undo/redo availability', () => {
    expect(historyMemo.canUndo).toBe(false);
    expect(historyMemo.canRedo).toBe(false);

    historyMemo.push(state);
    state.testState = 1;

    expect(historyMemo.canUndo).toBe(true);
    historyMemo.undo();
    expect(historyMemo.canRedo).toBe(true);
  });

  it('works with DefaultHistoryMemo', () => {
    const defaultHistoryMemo = new HistoryMemo();
    defaultHistoryMemo.push(state);
    expect(defaultHistoryMemo.canUndo).toBe(true);
    defaultHistoryMemo.undo();
    expect(defaultHistoryMemo.canRedo).toBe(true);
  });

  it('replaces the current memo without adding another undo step', () => {
    const provisionalMemo = createMemo(0);
    provisionalMemo.id = 'provisional';
    historyMemo.push(provisionalMemo);
    state.testState = 1;

    const replacementMemo = createMemo(10);
    replacementMemo.id = 'replacement';

    expect(
      historyMemo.replaceCurrentMemo(
        replacementMemo,
        (memo) => memo.id === 'provisional'
      )
    ).toBe(true);

    historyMemo.undo();
    expect(state.testState).toBe(10);
    expect(historyMemo.canUndo).toBe(false);

    historyMemo.redo();
    expect(state.testState).toBe(1);
  });

  it('replaces a matching memo in the current group', () => {
    const firstMemo = createMemo(0);
    firstMemo.id = 'first';
    const provisionalMemo = createMemo(0);
    provisionalMemo.id = 'provisional';

    historyMemo.startGroupRecording();
    historyMemo.push(firstMemo);
    historyMemo.push(provisionalMemo);
    historyMemo.endGroupRecording();

    const replacementMemo = createMemo(10);
    replacementMemo.id = 'replacement';

    expect(
      historyMemo.replaceCurrentMemo(
        replacementMemo,
        (memo) => memo.id === 'provisional'
      )
    ).toBe(true);
    expect(
      historyMemo.replaceCurrentMemo(
        createMemo(20),
        (memo) => memo.id === 'missing'
      )
    ).toBe(false);
  });
});
it('only forgets a stale history entry on actual traversal and never revives it', () => {
  const calls = [];
  let live = false;
  historyMemo.push({ restoreMemo: () => calls.push('base') });
  historyMemo.push({
    canRestore: () => live || 'retired',
    restoreMemo: () => calls.push('old'),
  });
  expect(historyMemo.canUndo).toBe(true);
  live = true;
  expect(historyMemo.undo()).toBe(true);
  historyMemo.redo();
  expect(calls).toEqual(['old', 'old']);
  live = false;
  historyMemo.undo();
  live = true;
  historyMemo.redo();
  expect(historyMemo.canRedo).toBe(false);
  expect(calls).toEqual(['old', 'old', 'base', 'base']);
});
it('gives temporary interactions precedence, including when a direct undo has no committed step', () => {
  const pending = [];
  let held = false;
  const stop = timelineOf(historyMemo).connect({
    available: (undo) => (held ? false : pending.length ? undo : undefined),
    move(undo) {
      if (held) return false;
      if (!pending.length) return;
      if (!undo) return false;
      pending.pop();
      return true;
    },
  });
  let calls = 0;
  pending.push(1);
  expect(historyMemo.canUndo).toBe(true);
  expect(historyMemo.undo()).toBe(true);
  historyMemo.push({ restoreMemo: () => calls++ });
  pending.push(2);
  held = true;
  expect(historyMemo.undo()).toBe(false);
  held = false;
  expect(historyMemo.undo()).toBe(true);
  expect(calls).toBe(0);
  stop();
  expect(historyMemo.undo()).toBe(true);
  expect(calls).toBe(1);
});
it('repeats the interaction check on every press, including after a committed step', () => {
  const calls = [];
  let pending = 2;
  const h = historyMemo;
  h.push({ restoreMemo: () => calls.push('old') });
  h.push({
    restoreMemo: () => {
      calls.push('data');
      pending = 1;
    },
  });
  timelineOf(h).connect({
    available: () => undefined,
    move() {
      if (!pending) return;
      pending--;
      calls.push('point');
      return true;
    },
  });
  expect(h.undo(4)).toBe(true);
  expect(calls).toEqual(['point', 'point', 'data', 'point']);
  expect(h.canUndo).toBe(true);
  expect(h.undo()).toBe(true);
  expect(calls.at(-1)).toBe('old');
});

it('interleaves pending work with committed groups without consuming their capacity', () => {
  const h = new HistoryMemo('test', 1);
  const calls = [];
  let pending, reversed;
  timelineOf(h).connect({
    available: () => undefined,
    move: () => undefined,
    choose(undo, order) {
      const stamp = undo ? pending : reversed;
      if (stamp > order)
        return {
          allowed: true,
          move() {
            calls.push(undo ? 'draft' : 'put back');
            if (undo) {
              reversed = timelineOf(h).mark();
              pending = undefined;
            } else {
              pending = timelineOf(h).mark();
              reversed = undefined;
            }
            return true;
          },
        };
    },
    onPush() {
      reversed = undefined;
    },
  });
  h.push({ restoreMemo: (undo) => calls.push(undo ? 'old' : 'new') });
  h.undo();
  pending = timelineOf(h).mark(); // A suggestion leaves redo intact.
  expect(h.canRedo).toBe(true);
  expect(h.canUndo).toBe(true);
  expect(h.redo()).toBe(true);
  expect(h.undo(2)).toBe(true);
  expect(h.redo(2)).toBe(true);
  expect(calls).toEqual(['old', 'new', 'old', 'draft', 'put back', 'new']);
  h.undo();
  pending = timelineOf(h).mark(true); // An edit ends redo.
  expect(h.canRedo).toBe(false);
  expect(h.undo()).toBe(true);
  h.push({ restoreMemo: () => {} });
  expect(reversed).toBeUndefined();
});

it('keeps an installed handler through a competing registration and stale disposal', () => {
  const h = new HistoryMemo();
  const link = timelineOf(h);
  const handler = { available: () => true, move: () => true };
  const dispose = link.connect(handler);
  expect(() =>
    link.connect({ available: () => false, move: () => false })
  ).toThrow(/already/);
  expect(h.canUndo).toBe(true);
  dispose();
  const release = link.connect(handler);
  dispose();
  expect(h.undo()).toBe(true);
  release();
  expect(h.canUndo).toBe(false);
});

it('retires dependent mixed groups without losing the cursor or independent redo', () => {
  const history = new HistoryMemo();
  const calls = [];
  const record = (id) =>
    history.push({ id, restoreMemo: (undo) => calls.push([id, undo]) });
  record('first');
  history.startGroupRecording();
  record('close');
  record('second');
  history.endGroupRecording();
  record('last');
  history.undo();
  timelineOf(history).retire((memo) => memo.id === 'close');
  expect(history.canUndo).toBe(true);
  expect(history.canRedo).toBe(true);
  history.undo(2);
  history.redo(3);
  expect(calls).toEqual([
    ['last', true],
    ['first', true],
    ['first', false],
    ['last', false],
  ]);
});
