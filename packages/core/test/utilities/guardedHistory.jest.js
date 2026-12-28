import { HistoryMemo } from '../../src/utilities/historyMemo';
import { timelineOf } from '../../src/utilities/historyMemo/bridge';
import Events from '../../src/enums/Events';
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

  describe.each([true, false])(
    'a press that cannot finish, undo %s',
    (undo) => {
      const press = () => (undo ? history.undo() : history.redo());
      /** Runs the member `bad` last. */
      function group(bad, ...others) {
        history.startGroupRecording();
        for (const member of undo ? [bad, ...others] : [...others, bad])
          history.push(member);
        history.endGroupRecording();
        if (!undo) history.undo();
        calls.length = 0;
        timelineOf(history).connect({
          available: () => undefined,
          move: () => undefined,
          onTakenBack: () => calls.push('back'),
        });
      }
      const [there, again] = undo ? ['-', '+'] : ['+', '-'];

      it('tells the input handler once, when everything is back', () => {
        let status = true;
        const told = jest.fn();
        group(
          {
            canRestore: (_undo, presence) => presence || status,
            onBlocked: () => calls.push('blocked'),
            restoreMemo: () => {},
          },
          { ...step('a'), onRestored: told },
          { ...step('b'), onRestored: told }
        );
        const [last, first] = undo ? ['a', 'b'] : ['b', 'a'];
        told.mockClear();
        status = false;
        expect(press()).toBe(false);
        expect(calls).toEqual([
          ...[there + first, there + last, again + last, again + first],
          ...['back', 'blocked'],
        ]);
        expect(told).not.toHaveBeenCalled();
        status = true;
        calls.length = 0;
        expect(press()).toBe(true);
        expect(calls).toEqual([there + first, there + last]);
        expect(told).toHaveBeenCalledTimes(2);
      });

      it('takes the others back when one cannot go, and gives the first error', () => {
        let fails = false;
        const stubborn = {
          restoreMemo(direction) {
            if (direction !== undo && fails) throw new Error('not back');
          },
        };
        const broken = {
          restoreMemo() {
            if (fails) throw new Error('not there');
          },
        };
        history.push(step('x'));
        group(
          broken,
          ...(undo ? [stubborn, step('a')] : [step('a'), stubborn])
        );
        fails = true;
        expect(press).toThrow('not there');
        expect(calls).toEqual([there + 'a', again + 'a', 'back']);
        fails = false;
        expect(history.canUndo).toBe(true);
        expect(history.undo()).toBe(true);
        expect(calls.at(-1)).toBe('-x');
      });

      it('is an error when a refused step cannot go back', () => {
        let ready = true;
        const refuses = {
          canRestore: (_undo, presence) => !!presence || ready,
          restoreMemo: () => {},
        };
        const stubborn = {
          restoreMemo(direction) {
            if (direction !== undo && !ready) throw new Error('not back');
          },
        };
        group(refuses, stubborn);
        ready = false;
        expect(press).toThrow('not back');
        ready = true;
        // The step is half done, so it leaves the list.
        expect(press()).toBe(false);
      });
    }
  );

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

  describe('steps that lost their effect', () => {
    it('skips a superseded step in the same call and forgets it', () => {
      let left = 1;
      history.push(step('a'));
      history.push(step('b', () => (left ? true : 'superseded')));
      left = 0;
      expect(history.canUndo).toBe(true);
      expect(history.undo()).toBe(true);
      left = 1;
      expect(history.redo(3)).toBe(true);
      expect(calls).toEqual(['-a', '+a']);
      expect(history.canRedo).toBe(false);
    });

    it('returns false when nothing is left to restore', () => {
      history.push(step('a', () => 'superseded'));
      expect(history.canUndo).toBe(false);
      expect(history.undo()).toBe(false);
      expect(calls).toEqual([]);
    });

    it('keeps a group while one member has an effect, and drops it as a whole', () => {
      let first = 'superseded';
      history.push(step('older'));
      history.startGroupRecording();
      history.push(step('a', () => first));
      history.push(step('b'));
      history.endGroupRecording();
      expect(history.undo()).toBe(true);
      expect(calls).toEqual(['-b', '-a']);
      first = 'retired';
      expect(history.canRedo).toBe(false);
      expect(history.redo()).toBe(false);
      expect(calls).toEqual(['-b', '-a']);
      expect(history.undo()).toBe(true);
      expect(calls.at(-1)).toBe('-older');
    });
  });

  describe('checks of a group', () => {
    it('asks each member again on the data that the members before it left', () => {
      const data = new Set(['row', 'paint']);
      history.push(step('older'));
      history.startGroupRecording();
      const add = (item, needs) => ({
        canRestore: (undo, presence) =>
          presence || !undo || !data.has(needs) || 'retired',
        restoreMemo: (undo) => (undo ? data.delete(item) : data.add(item)),
      });
      history.push(add('row', 'paint'));
      history.push(add('paint'));
      history.endGroupRecording();
      expect(history.undo()).toBe(true);
      expect([...data]).toEqual([]);
      expect(history.redo()).toBe(true);
      expect([...data]).toEqual(['row', 'paint']);
      expect(calls).toEqual([]);
    });

    it('tells about a change that came along with a step without an effect', () => {
      const events = [];
      const listener = () => events.push(history.canUndo);
      const moved = { undone: false };
      history.push(step('replaced', () => 'superseded'));
      timelineOf(history).amend({
        canRestore: () => 'superseded',
        restoreMemo: (undo) => (moved.undone = undo),
        onRestored: (undo) => calls.push(`told ${undo} ${moved.undone}`),
      });
      eventTarget.addEventListener(Events.UNDO_STATE_CHANGED, listener);
      try {
        expect(history.undo()).toBe(false);
      } finally {
        eventTarget.removeEventListener(Events.UNDO_STATE_CHANGED, listener);
      }
      expect(calls).toEqual(['-replaced', 'told true true']);
      // A button that listens learns that there is nothing to undo any more.
      expect(events).toEqual([false]);
    });

    it.each(['retired', 'superseded'])(
      'takes a group back that turns out to be %s, and goes on to the next step',
      (late) => {
        const told = jest.fn();
        history.push(step('older'));
        history.startGroupRecording();
        history.push({
          canRestore: (_undo, presence) => !!presence || late,
          restoreMemo: (undo) => calls.push(undo ? '-a' : '+a'),
          onRestored: told,
        });
        history.push({
          ...step(
            'b',
            (_undo, presence) => !!presence || late === 'retired' || late
          ),
          onRestored: told,
        });
        history.endGroupRecording();
        expect(history.undo()).toBe(true);
        expect(calls).toEqual(
          late === 'retired' ? ['-b', '+b', '-older'] : ['-b', '-a', '-older']
        );
        // Only the members that stay restored are told, also without a press.
        expect(told).toHaveBeenCalledTimes(late === 'retired' ? 0 : 2);
        expect(history.canUndo).toBe(false);
      }
    );
  });

  describe('listeners of a replay', () => {
    const observed = (id, onRestored) => ({ ...step(id), onRestored });

    it('hear about a step after all of it is restored and history has moved', () => {
      const seen = [];
      const look = (undo) =>
        seen.push([undo, [...calls], history.undo(), history.redo()]);
      history.startGroupRecording();
      history.push(observed('a', look));
      history.push(observed('b', look));
      history.endGroupRecording();
      history.undo();
      expect(seen).toEqual([
        [true, ['-b', '-a'], false, false],
        [true, ['-b', '-a'], false, false],
      ]);
      expect(history.canRedo).toBe(true);
      history.redo();
      expect(seen.at(-1)).toEqual([
        false,
        ['-b', '-a', '+a', '+b'],
        false,
        false,
      ]);
    });

    it('can record an edit, which ends the redo and a counted undo', () => {
      history.push(step('a'));
      history.push(observed('b', () => history.push(step('new'))));
      expect(history.undo(2)).toBe(true);
      expect(calls).toEqual(['-b']);
      expect(history.canRedo).toBe(false);
      expect(history.undo(2)).toBe(true);
      expect(calls).toEqual(['-b', '-new', '-a']);
    });

    it('cannot stop each other or the move with an error', () => {
      const told = jest.fn();
      history.startGroupRecording();
      history.push(observed('a', told));
      history.push(
        observed('b', (undo) => {
          if (undo) throw new Error('listener failed');
        })
      );
      history.endGroupRecording();
      expect(() => history.undo()).toThrow('listener failed');
      expect(told).toHaveBeenCalledTimes(1);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(calls).toEqual(['-b', '-a', '+a', '+b']);
    });
  });

  describe('a step that cannot move', () => {
    const listenOnce = (callback) => {
      const name = 'CORNERSTONE_TOOLS_UNDO_STATE_CHANGED';
      const listener = () => {
        eventTarget.removeEventListener(name, listener);
        callback();
      };
      eventTarget.addEventListener(name, listener);
    };

    it.each(['at once', 'after another member'])(
      'tells of its refusal %s when a listener can record an edit',
      (when) => {
        let held = when === 'at once';
        history.startGroupRecording();
        history.push({
          ...step('held', () => !held),
          onBlocked: () => history.push(step('answer')),
        });
        history.push({
          restoreMemo: () => (held = true),
        });
        history.endGroupRecording();
        expect(history.undo()).toBe(false);
        expect(calls).toEqual([]);
        held = false;
        expect(history.undo()).toBe(true);
        expect(calls).toEqual(['-answer']);
      }
    );

    it('leaves the state of the list right after an error', () => {
      history.push(step('older'));
      history.push({
        restoreMemo() {
          throw new Error('broken');
        },
      });
      const seen = [];
      listenOnce(() => seen.push(history.canUndo));
      expect(() => history.undo()).toThrow('broken');
      expect(seen).toEqual([true]);
      expect(history.undo()).toBe(true);
      expect(calls).toEqual(['-older']);
    });
  });

  describe('a change that nobody can see', () => {
    let place;
    /** Each move stores the data one place further. */
    const move = () => {
      place++;
      timelineOf(history).amend({
        canRestore: () => 'superseded',
        restoreMemo(undo) {
          place += undo ? -1 : 1;
          calls.push(undo ? '-move' : '+move');
        },
      });
    };
    /** A step finds its data only in the place where it was made. */
    const on = (id, made, status = () => true) =>
      step(id, (_undo, presence) =>
        presence || place === made ? status() : 'retired'
      );
    beforeEach(() => {
      place = 0;
    });

    it('belongs to the step before it and takes no press of its own', () => {
      move();
      expect(history.canUndo).toBe(false);
      history.push(on('a', 1));
      move();
      history.push(on('b', 2));
      expect(history.undo(2)).toBe(true);
      expect(calls).toEqual(['-b', '-move', '-a']);
      expect(history.canUndo).toBe(false);
      calls.length = 0;
      expect(history.redo(2)).toBe(true);
      expect(calls).toEqual(['+a', '+move', '+b']);
      expect(history.canRedo).toBe(false);
    });

    it('is still taken back when nothing else is left of that step', () => {
      history.push(on('a', 0));
      history.push(on('b', 0, () => 'superseded'));
      move();
      expect(history.undo()).toBe(true);
      expect(calls).toEqual(['-move', '-b', '-a']);
      expect(history.canUndo).toBe(false);
    });

    it('leaves alone when only its own data is unloaded', () => {
      history.push(on('a', 0));
      move();
      const owner = {};
      timelineOf(history).amend({
        dependencies: [owner],
        canRestore: () => 'superseded',
        restoreMemo: () => calls.push('unloaded'),
      });
      timelineOf(history).retire((memo) => memo.dependencies?.includes(owner));
      expect(history.undo()).toBe(true);
      expect(calls).toEqual(['-move', '-a']);
    });

    it('joins an open group', () => {
      history.startGroupRecording();
      history.push(on('a', 0));
      move();
      history.push(on('b', 1));
      history.endGroupRecording();
      expect(history.undo()).toBe(true);
      expect(calls).toEqual(['-b', '-move', '-a']);
      expect(history.canUndo).toBe(false);
    });

    describe('while Redo has steps', () => {
      /** Steps a, b and c, with `done` of them on. */
      const withRedo = (done) => {
        ['a', 'b', 'c'].forEach((id) => history.push(on(id, 0)));
        history.undo(3 - done);
        calls.length = 0;
      };

      it.each([
        [0, ['-move', '-move', '+a', '+b', '+c'], ['-c', '-b', '-a']],
        [1, ['-move', '-move', '+b', '+c'], ['-c', '-b', '-a']],
        [2, ['-move', '-move', '+c'], ['-c', '-b', '-a']],
      ])('is taken back by Redo after %i steps', (done, redo, undo) => {
        withRedo(done);
        move();
        move();
        calls.length = 0;
        expect(history.canRedo).toBe(true);
        expect(place).toBe(2);
        expect(history.redo(3)).toBe(true);
        expect(calls).toEqual(redo);
        expect(place).toBe(0);
        calls.length = 0;
        expect(history.undo(4)).toBe(true);
        expect(calls).toEqual(undo);
        expect(history.redo(3)).toBe(true);
        expect(history.canRedo).toBe(false);
      });

      it('goes along with Undo and Redo of its own step', () => {
        withRedo(1);
        move();
        calls.length = 0;
        expect(history.undo()).toBe(true);
        expect(history.redo(2)).toBe(true);
        expect(calls).toEqual(['-move', '-a', '+a', '+move', '-move', '+b']);
      });

      it('belongs to its step for good once a new edit ends Redo', () => {
        withRedo(1);
        move();
        history.push(on('d', 1));
        expect(history.canRedo).toBe(false);
        calls.length = 0;
        expect(history.undo(2)).toBe(true);
        expect(history.redo(2)).toBe(true);
        expect(calls).toEqual(['-d', '-move', '-a', '+a', '+move', '+d']);
      });

      it('is forgotten with the first new edit when no step is on', () => {
        withRedo(0);
        move();
        history.push(on('d', 1));
        calls.length = 0;
        expect(history.undo(2)).toBe(true);
        expect(calls).toEqual(['-d']);
        expect(place).toBe(1);
        expect(history.redo()).toBe(true);
      });

      it('stays when the step refuses, and comes back when it fails', () => {
        let status = false;
        history.push(on('a', 0));
        history.push(on('b', 0, () => status));
        status = true;
        history.undo();
        move();
        status = false;
        expect(history.canRedo).toBe(false);
        expect(history.redo()).toBe(false);
        expect(place).toBe(1);
        status = 'retired';
        expect(history.redo()).toBe(false);
        expect(place).toBe(1);
        // The lost step is gone, and the move still belongs to the first one.
        calls.length = 0;
        expect(history.undo()).toBe(true);
        expect(calls).toEqual(['-move', '-a']);
      });

      it('lets a step decide for itself when it cannot be taken back', () => {
        withRedo(1);
        timelineOf(history).amend({
          canRestore: () => 'retired',
          restoreMemo: () => {},
        });
        expect(history.redo()).toBe(true);
        expect(calls).toEqual(['+b']);
      });

      it('goes with the list', () => {
        withRedo(0);
        move();
        history.clear();
        history.push(on('d', 1));
        calls.length = 0;
        expect(history.undo(2)).toBe(true);
        expect(calls).toEqual(['-d']);
      });
    });
  });

  it('a check that throws does not block the steps before it', () => {
    history.push(step('a'));
    history.push(
      step('b', () => {
        throw new Error('broken check');
      })
    );
    expect(history.canUndo).toBe(true);
    expect(() => history.undo()).toThrow('broken check');
    expect(history.undo()).toBe(true);
    expect(calls).toEqual(['-a']);
  });

  it('reports a late refusal after the group was taken back', () => {
    const held = jest.fn(() => expect(calls).toEqual(['-b', '+b']));
    history.startGroupRecording();
    history.push({
      ...step('a', (_undo, presence) => !!presence),
      onBlocked: held,
    });
    history.push(step('b'));
    history.endGroupRecording();
    expect(history.undo()).toBe(false);
    expect(held).toHaveBeenCalledTimes(1);
  });

  it('holds no step beyond its size, and none of a replaced redo', () => {
    const memos = Array.from({ length: 6 }, (_, n) => step(String(n)));
    memos.forEach((memo) => history.push(memo));
    history.undo(2);
    history.push(step('new'));
    calls.length = 0;
    expect(history.undo(9)).toBe(true);
    expect(calls).toEqual(['-new', '-3']);
    for (const memo of [0, 1, 2, 4, 5].map((n) => memos[n]))
      expect(history.discard(memo)).toBe(false);
  });
});
