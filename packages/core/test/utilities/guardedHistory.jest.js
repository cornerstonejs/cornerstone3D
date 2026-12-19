import { HistoryMemo } from '../../src/utilities/historyMemo';
import eventTarget from '../../src/eventTarget';

describe('guarded history', () => {
  let history;
  let calls;
  const step = (id, canRestore) => ({
    id,
    canRestore,
    restoreMemo: (undo) => calls.push((undo ? '-' : '+') + id),
  });
  beforeEach(() => {
    history = new HistoryMemo('test', 3);
    calls = [];
  });

  it('leaves a full history and its redo intact after nested empty groups', () => {
    ['a', 'b', 'c'].forEach((id) => history.push(step(id)));
    history.undo();
    history.startGroupRecording();
    history.startGroupRecording();
    history.endGroupRecording();
    expect(history.undo()).toBe(false);
    expect(history.redo()).toBe(false);
    history.endGroupRecording();
    expect(history.redo()).toBe(true);
    expect(history.undo(4)).toBe(true);
    expect(calls).toEqual(['-c', '+c', '-c', '-b', '-a']);
  });

  it('checks an entire step before applying any member in either direction', () => {
    let available = false;
    history.push(step('older'));
    history.startGroupRecording();
    history.push(step('first', () => available));
    history.push(step('last'));
    history.endGroupRecording();
    expect(history.canUndo).toBe(false);
    expect(history.undoIf(() => true)).toBe(false);
    expect(history.undo(2)).toBe(false);
    expect(calls).toEqual([]);
    available = true;
    expect(history.undo()).toBe(true);
    available = false;
    expect(history.canRedo).toBe(false);
    expect(history.redo()).toBe(false);
    available = true;
    expect(history.redo()).toBe(true);
    expect(calls).toEqual(['-last', '-first', '+first', '+last']);
  });

  it('retires a replaced target before testing its protection', () => {
    history.push(step('older'));
    history.push(step('replaced', () => 'retired'));
    expect(history.canUndo).toBe(true);
    expect(history.undo()).toBe(true);
    history.redo(3);
    expect(calls).toEqual(['-older', '+older']);
    expect(history.canRedo).toBe(false);
  });

  it('stops a counted undo at a live restricted action', () => {
    history.push(step('a'));
    history.push(step('b', () => false));
    history.push(step('c'));
    expect(history.undo(3)).toBe(true);
    expect(calls).toEqual(['-c']);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(calls).toEqual(['-c', '+c']);
  });

  it('publishes events after a group and prevents recursive movement', () => {
    let ready = true;
    const onMove = () => {
      expect(calls).toEqual(['-b', '-a']);
      ready = false;
      calls.push(history.undo() ? 'recursed' : 'held');
    };
    eventTarget.addEventListenerOnce('CORNERSTONE_TOOLS_HISTORY_UNDO', onMove);
    history.push(step('x'));
    history.startGroupRecording();
    history.push(step('a', () => ready));
    history.push(step('b'));
    history.endGroupRecording();
    history.undo();
    expect(calls).toEqual(['-b', '-a', 'held']);
    expect(history.canRedo).toBe(false);
  });

  it.each([true, false])(
    'rolls back a throwing action and keeps independent history available (grouped: %s)',
    (grouped) => {
      history.push(step('x'));
      if (grouped) history.startGroupRecording();
      history.push({
        restoreMemo() {
          throw new Error('failed before write');
        },
      });
      if (grouped) {
        history.push(step('b'));
        history.endGroupRecording();
      }
      expect(() => history.undo()).toThrow('failed before write');
      const rollback = grouped ? ['-b', '+b'] : [];
      expect(calls).toEqual(rollback);
      expect(history.canRedo).toBe(false);
      expect(history.undo()).toBe(true);
      expect(history.redo()).toBe(true);
      expect(calls).toEqual([...rollback, '-x', '+x']);
      expect(history.canRedo).toBe(false);
    }
  );

  it('rolls back if an earlier callback protects a remaining target', () => {
    let ready = true;
    history.startGroupRecording();
    history.push(step('a', () => ready));
    history.push({
      restoreMemo(undo) {
        ready = !undo;
        calls.push(undo ? '-b' : '+b');
      },
    });
    history.endGroupRecording();
    expect(history.undo()).toBe(false);
    expect(calls).toEqual(['-b', '+b']);
    expect(history.canUndo).toBe(true);
  });

  it('clears a pending group when resizing and releases canceled steps', () => {
    history.startGroupRecording();
    history.push(step('a'));
    history.size = 2;
    history.endGroupRecording();
    history.push(step('b'));
    const provisional = history.push(step('c'));
    history.discard(provisional);
    history.undo(2);
    expect(calls).toEqual(['-b']);
    expect(history.canUndo).toBe(false);
    history.size = 0;
    history.push(step('a'));
    expect(history.canUndo).toBe(false);
  });
});
