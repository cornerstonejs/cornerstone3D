jest.mock('@cornerstonejs/core', () => {
  return {
    Enums: {
      Events: {
        ELEMENT_DISABLED: 'CORNERSTONE_ELEMENT_DISABLED',
        NEW_IMAGE: 'CORNERSTONE_NEW_IMAGE',
      },
      ViewportType: {
        PLANAR: 'planar',
        VOLUME_3D: 'volume3d',
      },
    },
    eventTarget: new EventTarget(),
    getRenderingEngine: jest.fn(),
    getRenderingEngines: jest.fn(),
    getEnabledElement: jest.fn(),
    getEnabledElementByViewportId: jest.fn(),
    utilities: {
      logger: {
        toolsLog: {
          getLogger: jest.fn(() => ({
            debug: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
            setLevel: jest.fn(),
          })),
        },
      },
      clonePoint3: jest.fn((point) => (point ? [...point] : undefined)),
      clip: jest.fn((value, low, high) => Math.min(Math.max(value, low), high)),
      isEqual: jest.fn((v1, v2) =>
        v1.every((value, index) => Math.abs(value - v2[index]) < 1e-5)
      ),
      isOpposite: jest.fn((v1, v2) =>
        v1.every((value, index) => Math.abs(value + v2[index]) < 1e-5)
      ),
      viewportSupportsDisplaySetAppearance: jest.fn(
        (viewport) =>
          typeof viewport?.getSourceDisplaySetId === 'function' &&
          typeof viewport?.getDefaultVOIRange === 'function'
      ),
    },
    viewportProjection: {
      getFraming: jest.fn(() => undefined),
      withFraming: jest.fn(() => undefined),
    },
  };
});

import {
  getRenderingEngine,
  getRenderingEngines,
  getEnabledElement,
  getEnabledElementByViewportId,
  eventTarget,
  viewportProjection,
} from '@cornerstonejs/core';

import Synchronizer from '../src/store/SynchronizerManager/Synchronizer';
import {
  createSynchronizer,
  getSynchronizer,
  getAllSynchronizers,
  getSynchronizersForViewport,
  destroySynchronizer,
  destroy as destroyAllSynchronizers,
} from '../src/store/SynchronizerManager';
import { state } from '../src/store/state';

import cameraSyncCallback from '../src/synchronizers/callbacks/cameraSyncCallback';
import voiSyncCallback from '../src/synchronizers/callbacks/voiSyncCallback';
import slabThicknessSyncCallback from '../src/synchronizers/callbacks/slabThicknessSyncCallback';
import viewFramingSyncCallback from '../src/synchronizers/callbacks/viewFramingSyncCallback';
import zoomPanSyncCallback from '../src/synchronizers/callbacks/zoomPanSyncCallback';
import {
  getSourceChange,
  isAskedImage,
  isSameFraming,
  setAskedImage,
} from '../src/synchronizers/callbacks/synchronizerGroup';
import areViewportsCoplanar from '../src/synchronizers/callbacks/areViewportsCoplanar';

/** A synchronizer that lists no viewport and has no option for one. */
const NO_GROUP = { getTargetViewports: () => [], getOptions: () => undefined };

/**
 * Builds a tiny fake "cornerstone world": a map of renderingEngineId ->
 * fake rendering engine (with a real DOM element per viewport), wired up to
 * the mocked getRenderingEngine/getEnabledElement so that Synchronizer's
 * source-viewport lookups and real DOM event dispatch both work end to end.
 */
function createWorld() {
  const engines = new Map();
  const elementToViewportInfo = new Map();

  function addViewport(renderingEngineId, viewportId) {
    const element = document.createElement('div');

    let engine = engines.get(renderingEngineId);
    if (!engine) {
      const viewportMap = new Map();
      engine = {
        id: renderingEngineId,
        __viewportMap: viewportMap,
        getViewport: jest.fn((id) => viewportMap.get(id)),
      };
      engines.set(renderingEngineId, engine);
    }
    engine.__viewportMap.set(viewportId, { element });
    elementToViewportInfo.set(element, { renderingEngineId, viewportId });

    return { renderingEngineId, viewportId, element };
  }

  getRenderingEngine.mockImplementation((id) => engines.get(id));
  getRenderingEngines.mockImplementation(() => [...engines.values()]);
  getEnabledElement.mockImplementation((el) => elementToViewportInfo.get(el));

  return { addViewport };
}

describe('Synchronizer', () => {
  let world;

  beforeEach(() => {
    jest.clearAllMocks();
    world = createWorld();
  });

  describe('when an old engine goes after a new one took its ids', () => {
    const ids = { renderingEngineId: 'page', viewportId: 'pane' };
    const disable = (element) =>
      eventTarget.dispatchEvent(
        new CustomEvent('CORNERSTONE_ELEMENT_DISABLED', {
          detail: { ...ids, element },
        })
      );

    it('keeps the new viewport and hears it on its own element', () => {
      const callback = jest.fn();
      const sync = new Synchronizer('remount', 'my-event', callback);
      const old = world.addViewport('page', 'pane').element;

      sync.add(ids);
      sync.addTarget(world.addViewport('page', 'other'));

      const { element } = world.addViewport('page', 'pane');

      sync.add(ids);
      disable(old);
      expect(sync.getSourceViewports()).toEqual([ids]);
      old.dispatchEvent(new CustomEvent('my-event'));
      expect(callback).not.toHaveBeenCalled();
      element.dispatchEvent(new CustomEvent('my-event'));
      expect(callback).toHaveBeenCalledTimes(1);

      disable(element);
      expect(sync.getSourceViewports()).toEqual([]);
      callback.mockClear();
      element.dispatchEvent(new CustomEvent('my-event'));
      expect(callback).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['its event', { eventSource: 'eventTarget' }, 'my-event'],
    [
      'an auxiliary event',
      { auxiliaryEvents: [{ name: 'other-event', source: 'eventTarget' }] },
      'other-event',
    ],
  ])('with %s on the global event target', (_name, options, eventName) => {
    /** Fires the event of a viewport and gives the viewports that followed. */
    function fire(callback, { renderingEngineId, viewportId }) {
      callback.mockClear();
      eventTarget.dispatchEvent(
        new CustomEvent(eventName, {
          detail: { renderingEngineId, viewportId },
        })
      );

      return callback.mock.calls.map(([, , target]) => target.viewportId);
    }

    it.each([
      ['is removed', (sync, viewport) => sync.remove(viewport)],
      [
        'is closed',
        (_sync, { renderingEngineId, viewportId }) =>
          eventTarget.dispatchEvent(
            new CustomEvent('CORNERSTONE_ELEMENT_DISABLED', {
              detail: { renderingEngineId, viewportId },
            })
          ),
      ],
    ])(
      'still follows the other sources when one %s, and stops with the last one',
      (_how, leave) => {
        const callback = jest.fn();
        const sync = new Synchronizer('shared', 'my-event', callback, options);
        const [a, b, c] = ['a', 'b', 'c'].map((id) =>
          world.addViewport('re1', id)
        );
        const removeListener = jest.spyOn(eventTarget, 'removeEventListener');
        const removals = () =>
          removeListener.mock.calls.filter(([name]) => name === eventName)
            .length;

        [a, b, c].forEach((viewport) => sync.add(viewport));
        expect(fire(callback, a)).toEqual(['b', 'c']);

        leave(sync, c);
        expect(fire(callback, a)).toEqual(['b']);
        expect(fire(callback, b)).toEqual(['a']);
        expect(fire(callback, c)).toEqual([]);

        leave(sync, b);
        expect(removals()).toBe(0);
        leave(sync, a);
        expect(removals()).toBe(1);
        removeListener.mockRestore();
      }
    );
  });

  it('runs the handler for the other targets when it throws for one', () => {
    const followed = [];
    const sync = new Synchronizer(
      'sync',
      'my-event',
      (_sync, _source, target) => {
        if (target.viewportId === 'broken') {
          throw new Error('this one does not follow');
        }
        followed.push(target.viewportId);
      }
    );
    const source = world.addViewport('re1', 'source');

    sync.addSource(source);
    ['first', 'broken', 'last'].forEach((viewportId) =>
      sync.addTarget({ renderingEngineId: 're1', viewportId })
    );
    source.element.dispatchEvent(new CustomEvent('my-event'));

    expect(followed).toEqual(['first', 'last']);
  });

  it('leaves out a target that a handler takes away, and no other', () => {
    const followed = [];
    const target = (viewportId) => ({ renderingEngineId: 're1', viewportId });
    const sync = new Synchronizer('sync', 'my-event', (_sync, _source, id) => {
      followed.push(id.viewportId);
      sync.removeTarget(target('first'));
      sync.removeTarget(target('third'));
    });
    const source = world.addViewport('re1', 'source');

    sync.addSource(source);
    ['first', 'second', 'third', 'fourth'].forEach((viewportId) =>
      sync.addTarget(target(viewportId))
    );
    source.element.dispatchEvent(new CustomEvent('my-event'));

    expect(followed).toEqual(['first', 'second', 'fourth']);
  });

  it('dispatches the event to all targets except the source itself', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-a', 'my-event', callback);
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    // The source is also registered as a target (as `add()` would do); it
    // must not receive its own event.
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-source' });
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target-1' });
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target-2' });

    const event = new CustomEvent('my-event');
    source.element.dispatchEvent(event);

    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenCalledWith(
      sync,
      { renderingEngineId: 're1', viewportId: 'vp-source' },
      { renderingEngineId: 're1', viewportId: 'vp-target-1' },
      event,
      {}
    );
    expect(callback).toHaveBeenCalledWith(
      sync,
      { renderingEngineId: 're1', viewportId: 'vp-source' },
      { renderingEngineId: 're1', viewportId: 'vp-target-2' },
      event,
      {}
    );
  });

  it('forwards the synchronizer options as the last callback argument', () => {
    const callback = jest.fn();
    const options = { syncColormap: true };
    const sync = new Synchronizer(
      'sync-options',
      'my-event',
      callback,
      options
    );
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    source.element.dispatchEvent(new CustomEvent('my-event'));

    expect(callback).toHaveBeenCalledWith(
      sync,
      expect.objectContaining({ viewportId: 'vp-source' }),
      { renderingEngineId: 're1', viewportId: 'vp-target' },
      expect.anything(),
      options
    );
  });

  it.each(['keep', 'remove', 'disable'])(
    'keeps only the latest source position while a target loads (%s)',
    async (action) => {
      const left = world.addViewport('a', 'pane');
      const right = world.addViewport('b', 'pane');
      const send = (view, detail) =>
        view.element.dispatchEvent(new CustomEvent('slice', { detail }));
      let finish;
      const loading = new Promise((resolve) => {
        finish = resolve;
      });
      const callback = jest.fn().mockImplementationOnce(() => {
        send(right, 'echo');
        return loading;
      });
      const sync = new Synchronizer('scroll', 'slice', callback, {
        synchronizesPosition: true,
      });
      sync.add(left);
      sync.add(right);
      try {
        send(left, 1);
        send(left, 2);
        send(left, 3);
        send(right, 'echo');
        expect(callback).toHaveBeenCalledTimes(1);
        if (action === 'remove') {
          sync.remove(left);
          sync.add(left);
        } else if (action === 'disable') {
          sync.setEnabled(false);
          sync.setEnabled(true);
        }
        finish();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(callback.mock.calls.map((call) => call[3].detail)).toEqual(
          action === 'keep' ? [1, 3] : [1]
        );
      } finally {
        sync.destroy();
      }
    }
  );

  it('does not fire while disabled and resumes firing once re-enabled', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-b', 'my-event', callback);
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    sync.setEnabled(false);
    source.element.dispatchEvent(new CustomEvent('my-event'));
    expect(callback).not.toHaveBeenCalled();

    sync.setEnabled(true);
    source.element.dispatchEvent(new CustomEvent('my-event'));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('isDisabled is true when there are no source viewports, even if enabled', () => {
    const sync = new Synchronizer('sync-c', 'my-event', jest.fn());
    expect(sync.isDisabled()).toBe(true);

    const source = world.addViewport('re1', 'vp-source');
    sync.addSource(source);
    expect(sync.isDisabled()).toBe(false);
  });

  it('removes the right listener when engine and pane names contain a colon', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('panes', 'change', callback);
    const left = world.addViewport('engine', 'read:left');
    const right = world.addViewport('engine:read', 'left');
    sync.addSource(left);
    sync.addSource(right);
    sync.addTarget({ renderingEngineId: 'engine', viewportId: 'frame' });
    sync.removeSource(left);
    try {
      left.element.dispatchEvent(new CustomEvent('change'));
      right.element.dispatchEvent(new CustomEvent('change'));
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback.mock.calls[0][1]).toMatchObject({
        renderingEngineId: 'engine:read',
        viewportId: 'left',
      });
    } finally {
      sync.destroy();
    }
  });

  it('does not add a duplicate source listener and does not double-fire', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-d', 'my-event', callback);
    const source = world.addViewport('re1', 'vp-source');
    const addListenerSpy = jest.spyOn(source.element, 'addEventListener');

    sync.addSource(source);
    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    // The synchronizer also (re)registers an ELEMENT_DISABLED listener on
    // every addSource/addTarget call, so filter to the main event name.
    const mainEventAddCalls = addListenerSpy.mock.calls.filter(
      (call) => call[0] === 'my-event'
    );
    expect(mainEventAddCalls).toHaveLength(1);
    expect(sync.getSourceViewports()).toHaveLength(1);

    source.element.dispatchEvent(new CustomEvent('my-event'));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('does not add a duplicate target', () => {
    const sync = new Synchronizer('sync-d2', 'my-event', jest.fn());
    const target = { renderingEngineId: 're1', viewportId: 'vp-target' };

    sync.addTarget(target);
    sync.addTarget(target);

    expect(sync.getTargetViewports()).toHaveLength(1);
  });

  it('tracks source/target membership via hasSourceViewport/hasTargetViewport', () => {
    const sync = new Synchronizer('sync-e', 'my-event', jest.fn());
    world.addViewport('re1', 'vp-source');

    // Pass a plain {renderingEngineId, viewportId} (rather than the fixture's
    // element-carrying object) so getSourceViewports() below can be compared
    // with a plain toEqual.
    sync.addSource({ renderingEngineId: 're1', viewportId: 'vp-source' });
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    expect(sync.hasSourceViewport('re1', 'vp-source')).toBe(true);
    expect(sync.hasSourceViewport('re1', 'vp-target')).toBe(false);
    expect(sync.hasTargetViewport('re1', 'vp-target')).toBe(true);
    expect(sync.hasTargetViewport('re1', 'vp-source')).toBe(false);

    expect(sync.getSourceViewports()).toEqual([
      { renderingEngineId: 're1', viewportId: 'vp-source' },
    ]);
    expect(sync.getTargetViewports()).toEqual([
      { renderingEngineId: 're1', viewportId: 'vp-target' },
    ]);
  });

  it('stops notifying a target after it is removed, and stops entirely after removeSource', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-f', 'my-event', callback);
    const source = world.addViewport('re1', 'vp-source');
    const target1 = { renderingEngineId: 're1', viewportId: 'vp-target-1' };
    const target2 = { renderingEngineId: 're1', viewportId: 'vp-target-2' };

    sync.addSource(source);
    sync.addTarget(target1);
    sync.addTarget(target2);

    sync.removeTarget(target1);
    source.element.dispatchEvent(new CustomEvent('my-event'));

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(
      sync,
      expect.objectContaining({ viewportId: 'vp-source' }),
      target2,
      expect.anything(),
      {}
    );

    callback.mockClear();
    sync.removeSource(source);
    source.element.dispatchEvent(new CustomEvent('my-event'));
    expect(callback).not.toHaveBeenCalled();
  });

  it('remove() removes a viewport from both the source and target lists', () => {
    const sync = new Synchronizer('sync-remove', 'my-event', jest.fn());
    const viewport = world.addViewport('re1', 'vp1');

    sync.add(viewport);
    expect(sync.hasSourceViewport('re1', 'vp1')).toBe(true);
    expect(sync.hasTargetViewport('re1', 'vp1')).toBe(true);

    sync.remove(viewport);
    expect(sync.hasSourceViewport('re1', 'vp1')).toBe(false);
    expect(sync.hasTargetViewport('re1', 'vp1')).toBe(false);
  });

  it('destroy tears down all listeners and clears source/target lists', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-g', 'my-event', callback);
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    sync.destroy();

    expect(sync.getSourceViewports()).toHaveLength(0);
    expect(sync.getTargetViewports()).toHaveLength(0);

    source.element.dispatchEvent(new CustomEvent('my-event'));
    expect(callback).not.toHaveBeenCalled();
  });

  it('supports the eventTarget event source option', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-h', 'my-event', callback, {
      eventSource: 'eventTarget',
    });
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    getEnabledElementByViewportId.mockImplementation((viewportId) =>
      viewportId === 'vp-source'
        ? { renderingEngineId: 're1', viewportId: 'vp-source' }
        : undefined
    );

    eventTarget.dispatchEvent(
      new CustomEvent('my-event', { detail: { viewportId: 'vp-source' } })
    );

    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('no longer receives eventTarget-sourced events after being removed', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-h2', 'my-event', callback, {
      eventSource: 'eventTarget',
    });
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    getEnabledElementByViewportId.mockImplementation((viewportId) =>
      viewportId === 'vp-source'
        ? { renderingEngineId: 're1', viewportId: 'vp-source' }
        : undefined
    );

    sync.removeSource(source);
    eventTarget.dispatchEvent(
      new CustomEvent('my-event', { detail: { viewportId: 'vp-source' } })
    );

    expect(callback).not.toHaveBeenCalled();
  });

  describe('with the eventTarget event source and two rendering engines that have a viewport with the same id', () => {
    let callback;
    let sync;

    beforeEach(() => {
      callback = jest.fn();
      sync = new Synchronizer('sync-h3', 'my-event', callback, {
        eventSource: 'eventTarget',
      });
      world.addViewport('re1', 'vp');
      world.addViewport('re2', 'vp');
      world.addViewport('re1', 'vp-other');
      getEnabledElementByViewportId.mockImplementation((viewportId) => ({
        renderingEngineId: 're1',
        viewportId,
      }));
    });

    afterEach(() => {
      sync.destroy();
    });

    it('takes the source from the rendering engine id of the event', () => {
      sync.add({ renderingEngineId: 're1', viewportId: 'vp' });
      sync.add({ renderingEngineId: 're2', viewportId: 'vp' });

      eventTarget.dispatchEvent(
        new CustomEvent('my-event', {
          detail: { viewportId: 'vp', renderingEngineId: 're2' },
        })
      );

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback.mock.calls[0][1]).toEqual({
        renderingEngineId: 're2',
        viewportId: 'vp',
      });
      expect(callback.mock.calls[0][2]).toEqual({
        renderingEngineId: 're1',
        viewportId: 'vp',
      });
    });

    it('ignores an event of a viewport that is not a source, though a source of another rendering engine has its id', () => {
      sync.addSource({ renderingEngineId: 're1', viewportId: 'vp' });
      sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-other' });

      eventTarget.dispatchEvent(
        new CustomEvent('my-event', {
          detail: { viewportId: 'vp', renderingEngineId: 're2' },
        })
      );

      expect(callback).not.toHaveBeenCalled();
    });

    it('ignores an event that gives the viewport id alone', () => {
      sync.add({ renderingEngineId: 're1', viewportId: 'vp' });
      sync.add({ renderingEngineId: 're2', viewportId: 'vp' });

      eventTarget.dispatchEvent(
        new CustomEvent('my-event', { detail: { viewportId: 'vp' } })
      );

      expect(callback).not.toHaveBeenCalled();
    });
  });

  it('listens for auxiliary events in addition to the main event', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-i', 'main-event', callback, {
      auxiliaryEvents: [{ name: 'aux-event' }],
    });
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    sync.addTarget({ renderingEngineId: 're1', viewportId: 'vp-target' });

    source.element.dispatchEvent(new CustomEvent('aux-event'));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('stores and retrieves per-viewport options', () => {
    const sync = new Synchronizer('sync-j', 'my-event', jest.fn());

    expect(sync.getOptions('vp1')).toBeUndefined();
    sync.setOptions('vp1', { foo: 'bar' });
    expect(sync.getOptions('vp1')).toEqual({ foo: 'bar' });
  });

  it('keeps the options of one viewport id apart for each rendering engine, and gives the options set without one to every rendering engine', () => {
    const sync = new Synchronizer('sync-j2', 'my-event', jest.fn());

    sync.setOptions('vp1', { foo: 'all' });
    sync.setOptions('vp1', { foo: 're2' }, 're2');

    expect(sync.getOptions('vp1')).toEqual({ foo: 'all' });
    expect(sync.getOptions('vp1', 're1')).toEqual({ foo: 'all' });
    expect(sync.getOptions('vp1', 're2')).toEqual({ foo: 're2' });

    sync.setOptions('vp1', { foo: 're1' }, 're1');

    expect(sync.getOptions('vp1', 're1')).toEqual({ foo: 're1' });
    expect(sync.getOptions('vp1', 're2')).toEqual({ foo: 're2' });
    expect(sync.getOptions('vp1')).toEqual({ foo: 'all' });
  });

  it('does not fire while there are no target viewports at all', () => {
    const callback = jest.fn();
    const sync = new Synchronizer('sync-k', 'my-event', callback);
    const source = world.addViewport('re1', 'vp-source');

    sync.addSource(source);
    // no targets added

    source.element.dispatchEvent(new CustomEvent('my-event'));
    expect(callback).not.toHaveBeenCalled();
  });
});

describe('SynchronizerManager', () => {
  beforeEach(() => {
    state.synchronizers.length = 0;
  });

  it('creates a synchronizer and retrieves it by id', () => {
    const handler = jest.fn();
    const sync = createSynchronizer('sync-x', 'evt', handler);

    expect(getSynchronizer('sync-x')).toBe(sync);
    expect(getAllSynchronizers()).toContain(sync);
  });

  it('throws when creating a synchronizer with a duplicate id', () => {
    createSynchronizer('dup', 'evt', jest.fn());

    expect(() => createSynchronizer('dup', 'evt', jest.fn())).toThrow(
      "Synchronizer with id 'dup' already exists."
    );
  });

  it('getSynchronizer returns undefined for an unknown id', () => {
    expect(getSynchronizer('does-not-exist')).toBeUndefined();
  });

  it('destroySynchronizer tears the instance down and removes it from state', () => {
    const sync = createSynchronizer('sync-y', 'evt', jest.fn());
    const destroySpy = jest.spyOn(sync, 'destroy');

    destroySynchronizer('sync-y');

    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(getSynchronizer('sync-y')).toBeUndefined();
  });

  it('destroySynchronizer is a no-op for an unknown id', () => {
    expect(() => destroySynchronizer('does-not-exist')).not.toThrow();
  });

  it('destroy() clears every synchronizer', () => {
    createSynchronizer('sync-z1', 'evt', jest.fn());
    createSynchronizer('sync-z2', 'evt', jest.fn());

    expect(getAllSynchronizers()).toHaveLength(2);

    destroyAllSynchronizers();

    expect(getAllSynchronizers()).toHaveLength(0);
  });

  describe('getSynchronizersForViewport', () => {
    let world;

    beforeEach(() => {
      jest.clearAllMocks();
      world = createWorld();
    });

    it('returns only enabled synchronizers referencing the given viewport', () => {
      const syncA = createSynchronizer('sync-filter-a', 'evt', jest.fn());
      syncA.addSource(world.addViewport('re1', 'vp1'));

      // A synchronizer is only "enabled" (per isDisabled()) once it has at
      // least one source viewport, so give syncB its own source elsewhere
      // and target vp1 to be picked up via hasTargetViewport.
      const syncB = createSynchronizer('sync-filter-b', 'evt', jest.fn());
      syncB.addSource(world.addViewport('re1', 'vp-other'));
      syncB.addTarget({ renderingEngineId: 're1', viewportId: 'vp1' });

      const syncCDisabled = createSynchronizer(
        'sync-filter-c',
        'evt',
        jest.fn()
      );
      syncCDisabled.addSource(world.addViewport('re1', 'vp1'));
      syncCDisabled.setEnabled(false);

      const syncUnrelated = createSynchronizer(
        'sync-filter-d',
        'evt',
        jest.fn()
      );
      syncUnrelated.addSource(world.addViewport('re1', 'vp2'));

      const result = getSynchronizersForViewport('vp1', 're1');

      expect(result).toEqual([syncA, syncB]);
    });

    it('throws when neither renderingEngineId nor viewportId is given', () => {
      expect(() => getSynchronizersForViewport(undefined, undefined)).toThrow();
    });
  });
});

describe('cameraSyncCallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does nothing while the rendering engine of the target does not exist', () => {
    getRenderingEngine.mockReturnValue(undefined);

    expect(() =>
      cameraSyncCallback(
        NO_GROUP,
        { renderingEngineId: 're1', viewportId: 'source' },
        { renderingEngineId: 're1', viewportId: 'target' },
        { detail: { camera: {} } }
      )
    ).not.toThrow();
  });

  it('copies the view reference and zoom/pan presentation for Generic viewports', () => {
    const sourceViewReference = { FrameOfReferenceUID: 'FOR1' };
    const zoomPanPresentation = { zoom: 2, pan: [1, 1] };
    const zoomPanViewState = { zoom: 2, pan: [1, 1], resolved: true };
    const sourceViewport = {
      getViewReference: jest.fn(() => sourceViewReference),
    };
    const targetViewport = {
      setViewReference: jest.fn(),
      setViewState: jest.fn(),
      render: jest.fn(),
    };

    viewportProjection.getFraming.mockReturnValueOnce(zoomPanPresentation);
    viewportProjection.withFraming.mockReturnValueOnce(zoomPanViewState);

    getRenderingEngine.mockImplementation((id) =>
      id === 're-source'
        ? { getViewport: jest.fn(() => sourceViewport) }
        : { getViewport: jest.fn(() => targetViewport) }
    );

    cameraSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're-source', viewportId: 'source' },
      { renderingEngineId: 're-target', viewportId: 'target' },
      { detail: { camera: {} } }
    );

    expect(targetViewport.setViewReference).toHaveBeenCalledWith(
      sourceViewReference
    );
    expect(viewportProjection.getFraming).toHaveBeenCalledWith(sourceViewport, {
      selector: { pan: true, zoom: true },
    });
    expect(viewportProjection.withFraming).toHaveBeenCalledWith(
      targetViewport,
      zoomPanPresentation,
      undefined,
      undefined
    );
    expect(targetViewport.setViewState).toHaveBeenCalledWith(zoomPanViewState);
    expect(targetViewport.render).toHaveBeenCalledTimes(1);
  });

  it('bails out when the target viewport cannot be resolved', () => {
    const sourceViewport = { getViewReference: jest.fn(() => ({})) };

    getRenderingEngine.mockImplementation((id) =>
      id === 're-source'
        ? { getViewport: jest.fn(() => sourceViewport) }
        : { getViewport: jest.fn(() => undefined) }
    );

    expect(() =>
      cameraSyncCallback(
        NO_GROUP,
        { renderingEngineId: 're-source', viewportId: 'source' },
        { renderingEngineId: 're-target', viewportId: 'target' },
        { detail: { camera: {} } }
      )
    ).not.toThrow();
    expect(sourceViewport.getViewReference).not.toHaveBeenCalled();
  });

  it('bails out for Generic viewports when the source viewport cannot be resolved', () => {
    const targetViewport = { setViewReference: jest.fn(), render: jest.fn() };
    getRenderingEngine.mockImplementation((id) =>
      id === 're-target'
        ? { getViewport: jest.fn(() => targetViewport) }
        : undefined
    );

    cameraSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're-source', viewportId: 'source' },
      { renderingEngineId: 're-target', viewportId: 'target' },
      { detail: { camera: {} } }
    );

    expect(targetViewport.setViewReference).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  const SQRT_HALF = Math.sqrt(0.5);
  const UNTURNED = { rotation: 0, flipHorizontal: false, flipVertical: false };
  const SOURCE = { renderingEngineId: 're', viewportId: 'source' };
  const TARGET = { renderingEngineId: 're', viewportId: 'target' };
  const GROUP = { renderingEngineId: 're', viewportId: 'group' };

  /**
   * A stand-in of a planar viewport that shows a volume: its camera, its
   * frame of reference, the rotation and the flips of its framing, its scale
   * against the fit, and its slices, whose centres lie `first + index *
   * step` along its normal. `setViewState` and `setViewReference` record
   * what they are given.
   */
  function makePlanarViewport({
    camera,
    framing = UNTURNED,
    frameOfReferenceUID = 'FOR1',
    mode = 'volume',
    scale = [1, 1],
    slices = { first: 0, step: 1, count: 10, index: 0 },
  }) {
    const centreOf = (index) =>
      camera.viewPlaneNormal.map(
        (component) => component * (slices.first + index * slices.step)
      );

    return {
      type: 'planar',
      framing,
      getResolvedView: jest.fn(() => ({ toICamera: () => camera })),
      getFrameOfReferenceUID: jest.fn(() => frameOfReferenceUID),
      getCurrentMode: jest.fn(() => mode),
      canRenderOrientation: jest.fn(() => mode !== 'stack'),
      getScale: jest.fn(() => scale),
      getNumberOfSlices: jest.fn(() => slices.count),
      getSliceIndex: jest.fn(() => slices.index),
      getViewReference: jest.fn(({ sliceIndex } = {}) => ({
        cameraFocalPoint: centreOf(sliceIndex ?? slices.index),
      })),
      setViewState: jest.fn(),
      setViewReference: jest.fn(),
      render: jest.fn(),
    };
  }

  /** A camera of a planar view along a normal. */
  function makeCamera({
    focalPoint = [0, 0, 0],
    viewPlaneNormal = [0, 0, 1],
    viewUp = [0, -1, 0],
    parallelScale = 100,
  } = {}) {
    return { focalPoint, viewPlaneNormal, viewUp, parallelScale };
  }

  /**
   * A synchronizer whose targets are the panes given, in that order, and the
   * rendering engine that holds the stand-ins by viewport id.
   */
  function makeGroup(viewports, targets = [SOURCE, TARGET]) {
    viewportProjection.getFraming.mockImplementation(
      (viewport, { selector }) => (selector.rotation ? viewport.framing : {})
    );
    getRenderingEngine.mockImplementation(() => ({
      getViewport: jest.fn((viewportId) => viewports[viewportId]),
    }));

    const entries = targets.map((id) => ({ ...id }));

    return { getTargetViewports: () => entries };
  }

  afterEach(() => {
    viewportProjection.getFraming.mockImplementation(() => undefined);
    viewportProjection.withFraming.mockImplementation(() => undefined);
  });

  it('gives a planar target of the same view the rotation, the parallel scale and the centre of the source, in one write of its view state', () => {
    const camera = makeCamera({
      focalPoint: [10, 20, 5],
      viewPlaneNormal: [0, 0, -1],
      viewUp: [-SQRT_HALF, -SQRT_HALF, 0],
    });
    const source = makePlanarViewport({
      camera,
      framing: { ...UNTURNED, rotation: 45 },
    });
    const target = makePlanarViewport({
      camera: makeCamera({
        focalPoint: [0, 0, 5],
        viewPlaneNormal: [0, 0, -1],
        parallelScale: 150,
      }),
    });
    const synchronizer = makeGroup({ source, target });

    cameraSyncCallback(synchronizer, SOURCE, TARGET, {
      detail: {
        camera,
        previousCamera: makeCamera({ focalPoint: [10, 20, 5] }),
      },
    });

    expect(target.setViewReference).not.toHaveBeenCalled();
    expect(target.setViewState).toHaveBeenCalledTimes(1);
    expect(target.setViewState).toHaveBeenCalledWith({
      anchorWorld: [10, 20, 5],
      anchorCanvas: [0.5, 0.5],
      scale: [1.5, 1.5],
      scaleMode: 'fit',
      displayArea: undefined,
      rotation: 45,
      flipHorizontal: false,
      flipVertical: false,
    });
  });

  it('gives a planar target the flips and the rotation of a flipped source', () => {
    const camera = makeCamera({ viewUp: [0.5, -Math.sqrt(0.75), 0] });
    const source = makePlanarViewport({
      camera,
      framing: { ...UNTURNED, rotation: 30, flipHorizontal: true },
    });
    const target = makePlanarViewport({
      camera: makeCamera({ viewPlaneNormal: [0, 0, -1] }),
    });
    const synchronizer = makeGroup({ source, target });

    cameraSyncCallback(synchronizer, SOURCE, TARGET, {
      detail: { camera, previousCamera: makeCamera() },
    });

    expect(target.setViewState).toHaveBeenCalledWith({
      rotation: 30,
      flipHorizontal: true,
      flipVertical: false,
    });
  });

  it('does not write a planar target that has the view up, the scale and the centre of the source', () => {
    const camera = makeCamera({
      viewPlaneNormal: [0, 0, -1],
      viewUp: [-SQRT_HALF, -SQRT_HALF, 0],
    });
    const source = makePlanarViewport({
      camera,
      framing: { ...UNTURNED, rotation: 45 },
    });
    const target = makePlanarViewport({ camera: { ...camera } });
    const synchronizer = makeGroup({ source, target });

    cameraSyncCallback(synchronizer, SOURCE, TARGET, {
      detail: { camera, previousCamera: makeCamera({ parallelScale: 90 }) },
    });

    expect(target.setViewState).not.toHaveBeenCalled();
    expect(target.setViewReference).not.toHaveBeenCalled();
  });

  it('keeps the slice of a target when the source zooms, and gives it the parallel scale of the source', () => {
    const camera = makeCamera({ focalPoint: [0, 0, 7.4], parallelScale: 80 });
    const source = makePlanarViewport({ camera });
    const target = makePlanarViewport({
      camera: makeCamera({ focalPoint: [0, 0, 3], parallelScale: 120 }),
      slices: { first: 0, step: 1, count: 10, index: 3 },
    });
    const synchronizer = makeGroup({ source, target });

    cameraSyncCallback(synchronizer, SOURCE, TARGET, {
      detail: {
        camera,
        previousCamera: makeCamera({ focalPoint: [0, 0, 7.4] }),
      },
    });

    expect(target.setViewState).toHaveBeenCalledWith({
      anchorWorld: [0, 0, 3],
      anchorCanvas: [0.5, 0.5],
      scale: [1.5, 1.5],
      scaleMode: 'fit',
      displayArea: undefined,
    });
  });

  it('moves a target to the point of a source that scrolls when the target is not on its slice nearest to it, and does not write a target that is', () => {
    const scroll = (from, to, index) => {
      const camera = makeCamera({ focalPoint: [0, 0, to] });
      const source = makePlanarViewport({ camera });
      const target = makePlanarViewport({
        camera: makeCamera({ focalPoint: [0, 0, index] }),
        slices: { first: 0, step: 1, count: 10, index },
      });
      const synchronizer = makeGroup({ source, target });

      cameraSyncCallback(synchronizer, SOURCE, TARGET, {
        detail: {
          camera,
          previousCamera: makeCamera({ focalPoint: [0, 0, from] }),
        },
      });

      return target.setViewState.mock.calls;
    };

    expect(scroll(6.4, 7.4, 3)).toEqual([
      [{ slice: { kind: 'volumePoint', sliceWorldPoint: [0, 0, 7.4] } }],
    ]);
    expect(scroll(6.4, 7.4, 7)).toEqual([]);
    expect(scroll(6.5, 7.5, 7)).toEqual([]);
    expect(scroll(20, 30, 9)).toEqual([]);
  });

  it('gives the source the scale, the centre and the view up of the first pane of the group in step at its mount, and moves no slice and writes no target', () => {
    const groupCamera = makeCamera({
      focalPoint: [4, 5, 6.2],
      parallelScale: 50,
    });
    const sourceCamera = makeCamera({
      focalPoint: [0, 0, 2],
      parallelScale: 100,
    });
    const group = makePlanarViewport({
      camera: groupCamera,
      slices: { first: 0, step: 1, count: 10, index: 6 },
    });
    const source = makePlanarViewport({
      camera: sourceCamera,
      slices: { first: 0, step: 1, count: 10, index: 2 },
    });
    const target = makePlanarViewport({
      camera: { ...groupCamera },
      slices: { first: 0, step: 1, count: 10, index: 6 },
    });
    const synchronizer = makeGroup({ group, source, target }, [
      GROUP,
      SOURCE,
      TARGET,
    ]);

    cameraSyncCallback(synchronizer, GROUP, TARGET, {
      detail: { camera: groupCamera, previousCamera: makeCamera() },
    });

    const mount = {
      detail: {
        cause: 'mount',
        camera: sourceCamera,
        previousCamera: { ...sourceCamera },
      },
    };

    cameraSyncCallback(synchronizer, SOURCE, TARGET, mount);
    cameraSyncCallback(synchronizer, SOURCE, GROUP, mount);

    expect(target.setViewState).not.toHaveBeenCalled();
    expect(group.setViewState).not.toHaveBeenCalled();
    expect(source.setViewState).toHaveBeenCalledTimes(1);
    expect(source.setViewState).toHaveBeenCalledWith({
      anchorWorld: [4, 5, 2],
      anchorCanvas: [0.5, 0.5],
      scale: [2, 2],
      scaleMode: 'fit',
      displayArea: undefined,
    });
  });

  it('gives a pane that joins a group of one placed pane, which no event put in step, the scale and the centre of that pane at its mount, and lets it drive a group of several placed panes none of which is in step', () => {
    const placedCamera = makeCamera({
      focalPoint: [4, 5, 6.2],
      parallelScale: 50,
    });
    const sourceCamera = makeCamera({
      focalPoint: [0, 0, 2],
      parallelScale: 100,
    });
    const mount = {
      detail: {
        cause: 'mount',
        camera: sourceCamera,
        previousCamera: { ...sourceCamera },
      },
    };
    const placed = makePlanarViewport({
      camera: placedCamera,
      slices: { first: 0, step: 1, count: 10, index: 6 },
    });
    const source = makePlanarViewport({
      camera: sourceCamera,
      slices: { first: 0, step: 1, count: 10, index: 2 },
    });

    cameraSyncCallback(
      makeGroup({ group: placed, source }, [GROUP, SOURCE]),
      SOURCE,
      GROUP,
      mount
    );

    expect(placed.setViewState).not.toHaveBeenCalled();
    expect(source.setViewState).toHaveBeenCalledTimes(1);
    expect(source.setViewState).toHaveBeenCalledWith({
      anchorWorld: [4, 5, 2],
      anchorCanvas: [0.5, 0.5],
      scale: [2, 2],
      scaleMode: 'fit',
      displayArea: undefined,
    });

    const placedPanes = [placedCamera, makeCamera({ parallelScale: 70 })].map(
      (camera) =>
        makePlanarViewport({
          camera,
          slices: { first: 0, step: 1, count: 10, index: 6 },
        })
    );
    const driver = makePlanarViewport({
      camera: sourceCamera,
      slices: { first: 0, step: 1, count: 10, index: 2 },
    });
    const synchronizer = makeGroup(
      { group: placedPanes[0], target: placedPanes[1], source: driver },
      [GROUP, TARGET, SOURCE]
    );

    const driverMount = {
      detail: {
        cause: 'mount',
        camera: sourceCamera,
        previousCamera: { ...sourceCamera },
      },
    };

    cameraSyncCallback(synchronizer, SOURCE, GROUP, driverMount);
    cameraSyncCallback(synchronizer, SOURCE, TARGET, driverMount);

    expect(driver.setViewState).not.toHaveBeenCalled();
    placedPanes.forEach((pane) =>
      expect(pane.setViewState).toHaveBeenCalledTimes(1)
    );
  });

  it('turns a target of another plane through a view reference of the plane and the point of the source, and gives a target that cannot render that plane nothing', () => {
    const camera = makeCamera({
      focalPoint: [1, 2, 3],
      viewPlaneNormal: [0, 0, -1],
    });
    const source = makePlanarViewport({ camera });
    const otherPlane = makeCamera({
      viewPlaneNormal: [1, 0, 0],
      viewUp: [0, 0, 1],
    });
    const volume = makePlanarViewport({ camera: otherPlane });
    const stack = makePlanarViewport({ camera: otherPlane, mode: 'stack' });

    [volume, stack].forEach((target) => {
      const synchronizer = makeGroup({ source, target });

      cameraSyncCallback(synchronizer, SOURCE, TARGET, {
        detail: { camera, previousCamera: makeCamera() },
      });
    });

    expect(volume.setViewReference).toHaveBeenCalledWith({
      FrameOfReferenceUID: 'FOR1',
      viewPlaneNormal: [0, 0, -1],
      viewUp: [0, -1, 0],
      cameraFocalPoint: [1, 2, 3],
    });
    expect(stack.setViewReference).not.toHaveBeenCalled();
    expect(stack.setViewState).not.toHaveBeenCalled();
  });
});

describe('voiSyncCallback', () => {
  const RANGE = { lower: 0, upper: 1 };

  /** A DISPLAY_SET_APPEARANCE_CHANGED of the source display set `ct`. */
  function appearanceEvent(detail) {
    return {
      detail: {
        viewportId: 'source',
        renderingEngineId: 're',
        displaySetId: 'ct',
        role: 'source',
        cause: 'edit',
        changedKeys: ['voiRange'],
        overrides: {},
        effective: {},
        ...detail,
      },
    };
  }

  /** A stand-in of a target viewport that shows these display sets. */
  function makeTarget(displaySetIds = ['ct'], members = {}) {
    return {
      getDisplaySets: jest.fn(() =>
        displaySetIds.map((displaySetId) => ({ displaySetId }))
      ),
      getSourceDisplaySetId: jest.fn(() => displaySetIds[0]),
      isReferenceViewable: jest.fn(() => false),
      setDisplaySetAppearance: jest.fn(),
      resetDisplaySetAppearance: jest.fn(),
      render: jest.fn(),
      ...members,
    };
  }

  function sync(tViewport, detail, options) {
    getRenderingEngine.mockReturnValue({
      getViewport: jest.fn(() => tViewport),
    });
    voiSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're', viewportId: 'source' },
      { renderingEngineId: 're', viewportId: 'target' },
      appearanceEvent(detail),
      options
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('copies nothing for a mount or a default window, which carry no override', () => {
    const tViewport = makeTarget();

    sync(
      tViewport,
      {
        cause: 'mount',
        changedKeys: ['voiRange', 'invert', 'visible'],
        effective: { voiRange: RANGE, invert: false, visible: true },
      },
      { syncInvertState: true, syncColormap: true }
    );
    sync(tViewport, {
      cause: 'default',
      changedKeys: ['voiRange'],
      effective: { voiRange: RANGE },
    });

    expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(tViewport.resetDisplaySetAppearance).not.toHaveBeenCalled();
    expect(tViewport.render).not.toHaveBeenCalled();
  });

  it('copies the override of the window that an edit set to the same display set of the target, and renders', () => {
    const tViewport = makeTarget(['ct', 'pt']);

    sync(tViewport, {
      overrides: { voiRange: RANGE, visible: false },
      effective: { voiRange: RANGE, visible: false },
    });

    expect(tViewport.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { voiRange: RANGE }],
    ]);
    expect(tViewport.render).toHaveBeenCalledTimes(1);
  });

  it('propagates invert and colormap only when the matching sync options are enabled', () => {
    const detail = {
      changedKeys: ['voiRange', 'invert', 'colormap'],
      overrides: { voiRange: RANGE, invert: true, colormap: { name: 'hot' } },
    };
    const withOptions = makeTarget();
    const withoutOptions = makeTarget();

    sync(withOptions, detail, { syncInvertState: true, syncColormap: true });
    sync(withoutOptions, detail);

    expect(withOptions.setDisplaySetAppearance).toHaveBeenCalledWith('ct', {
      voiRange: RANGE,
      invert: true,
      colormap: { name: 'hot' },
    });
    expect(withoutOptions.setDisplaySetAppearance).toHaveBeenCalledWith('ct', {
      voiRange: RANGE,
    });
  });

  it('copies the opacity with the colormap under syncColormap, as the one opacity of the layer, and resets it in the target', () => {
    const detail = {
      changedKeys: ['opacity', 'colormap'],
      overrides: {
        opacity: 0.4,
        colormap: { name: 'hsv', opacityMapping: [{ value: 0, opacity: 0 }] },
      },
    };
    const withOption = makeTarget();
    const withoutOption = makeTarget();
    const reset = makeTarget();

    sync(withOption, detail, { syncColormap: true });
    sync(withoutOption, detail);
    sync(
      reset,
      { cause: 'reset', changedKeys: ['opacity'], overrides: {} },
      { syncColormap: true }
    );

    expect(withOption.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { colormap: detail.overrides.colormap, opacity: 0.4 }],
    ]);
    expect(withoutOption.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(reset.resetDisplaySetAppearance.mock.calls).toEqual([
      ['ct', ['opacity']],
    ]);
  });

  it('copies only the synced keys that the edit changed', () => {
    const tViewport = makeTarget();

    sync(
      tViewport,
      {
        changedKeys: ['invert'],
        overrides: { voiRange: RANGE, invert: true },
      },
      { syncInvertState: true }
    );

    expect(tViewport.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { invert: true }],
    ]);
  });

  it('does nothing for an edit of keys that it does not synchronise', () => {
    const tViewport = makeTarget();

    sync(tViewport, {
      changedKeys: ['slabThickness', 'opacity'],
      overrides: { slabThickness: 5, opacity: 0.5 },
    });

    expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(tViewport.render).not.toHaveBeenCalled();
  });

  it('resets a key in the target whose override the edit removed', () => {
    const tViewport = makeTarget();

    sync(tViewport, { changedKeys: ['voiRange'], overrides: {} });

    expect(tViewport.resetDisplaySetAppearance.mock.calls).toEqual([
      ['ct', ['voiRange']],
    ]);
    expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
  });

  it('resets the same keys in the target on a reset, and copies no effective value of the source', () => {
    const tViewport = makeTarget();

    sync(
      tViewport,
      {
        cause: 'reset',
        changedKeys: ['voiRange', 'invert', 'colormap'],
        overrides: {},
        effective: { voiRange: RANGE, invert: false },
      },
      { syncInvertState: true }
    );

    expect(tViewport.resetDisplaySetAppearance.mock.calls).toEqual([
      ['ct', ['voiRange', 'invert']],
    ]);
    expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
  });

  it('routes the change of a volume to the display set of the target that shows the volume', () => {
    const tViewport = makeTarget(['other-ct'], {
      getDisplaySetIdForVolumeId: jest.fn(() => 'other-ct'),
    });

    sync(tViewport, {
      displaySetId: 'ct',
      volumeId: 'v1',
      overrides: { voiRange: RANGE },
    });

    expect(tViewport.getDisplaySetIdForVolumeId).toHaveBeenCalledWith('v1');
    expect(tViewport.setDisplaySetAppearance).toHaveBeenCalledWith('other-ct', {
      voiRange: RANGE,
    });
  });

  it('gives the change of the source of a stack to the source of a target that shows another stack', () => {
    const tViewport = makeTarget(['other-stack']);

    sync(tViewport, { overrides: { voiRange: RANGE } });

    expect(tViewport.setDisplaySetAppearance).toHaveBeenCalledWith(
      'other-stack',
      { voiRange: RANGE }
    );
  });

  describe('between a view of one volume and a view of another', () => {
    const CHANGE = { volumeId: 'vCT', overrides: { voiRange: RANGE } };

    /** A target that shows these volumes, by display set; the first is its source. */
    function makeVolumeTarget(volumeIds, segmentations = []) {
      const shown = Object.keys(volumeIds);

      return makeTarget(shown, {
        getDisplaySets: jest.fn(({ includeSegmentations = true } = {}) =>
          [...shown, ...(includeSegmentations ? segmentations : [])].map(
            (displaySetId) => ({ displaySetId })
          )
        ),
        getDisplaySetIdForVolumeId: jest.fn((volumeId) =>
          shown.find((displaySetId) => volumeIds[displaySetId] === volumeId)
        ),
      });
    }

    it('gives the window to the only series of the target', () => {
      const tViewport = makeVolumeTarget({ mr: 'vMR' });

      sync(tViewport, CHANGE);

      expect(tViewport.setDisplaySetAppearance.mock.calls).toEqual([
        ['mr', { voiRange: RANGE }],
      ]);
      expect(tViewport.render).toHaveBeenCalledTimes(1);
    });

    it('resets the window of that series on a reset', () => {
      const tViewport = makeVolumeTarget({ mr: 'vMR' });

      sync(tViewport, { ...CHANGE, cause: 'reset', overrides: {} });

      expect(tViewport.resetDisplaySetAppearance.mock.calls).toEqual([
        ['mr', ['voiRange']],
      ]);
      expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    });

    it('does not count a segmentation of the target as a series', () => {
      const tViewport = makeVolumeTarget({ mr: 'vMR' }, ['seg']);

      sync(tViewport, CHANGE);

      expect(tViewport.setDisplaySetAppearance.mock.calls).toEqual([
        ['mr', { voiRange: RANGE }],
      ]);
    });

    it('leaves a fusion that does not show the volume alone', () => {
      const tViewport = makeVolumeTarget({ mr: 'vMR', pt: 'vPT' });

      sync(tViewport, CHANGE);

      expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
      expect(tViewport.render).not.toHaveBeenCalled();
    });

    it('leaves a view of one series alone when an overlay that it does not show changes', () => {
      const tViewport = makeVolumeTarget({ mr: 'vMR' });

      sync(tViewport, {
        ...CHANGE,
        displaySetId: 'pt',
        volumeId: 'vPT',
        role: 'overlay',
      });

      expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
      expect(tViewport.render).not.toHaveBeenCalled();
    });

    it('prefers the display set that shows the same volume', () => {
      const tViewport = makeVolumeTarget({ mr: 'vMR', 'other-ct': 'vCT' });

      sync(tViewport, CHANGE);

      expect(tViewport.setDisplaySetAppearance.mock.calls).toEqual([
        ['other-ct', { voiRange: RANGE }],
      ]);
    });
  });

  it('skips an overlay that the target does not show, and does not render', () => {
    const tViewport = makeTarget(['ct'], {
      getDisplaySetIdForVolumeId: jest.fn(() => undefined),
    });

    sync(tViewport, {
      displaySetId: 'pt',
      role: 'overlay',
      volumeId: 'unmatched-volume',
      overrides: { voiRange: RANGE },
    });

    expect(tViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(tViewport.render).not.toHaveBeenCalled();
  });

  it('does nothing while the rendering engine of the target does not exist', () => {
    getRenderingEngine.mockReturnValue(undefined);

    expect(() =>
      voiSyncCallback(
        NO_GROUP,
        { renderingEngineId: 're', viewportId: 'source' },
        { renderingEngineId: 're', viewportId: 'target' },
        appearanceEvent({ overrides: { voiRange: RANGE } })
      )
    ).not.toThrow();
  });
});

describe('slabThicknessSyncCallback', () => {
  /**
   * A stand-in of a next viewport in the content mode given, volume by
   * default, whose display sets have the slab thicknesses given, the first
   * one as its source display set.
   */
  function makeSlabViewport(slabThicknesses, mode = 'volume') {
    const presentations = new Map(
      Object.entries(slabThicknesses).map(([displaySetId, slabThickness]) => [
        displaySetId,
        { slabThickness },
      ])
    );

    return {
      getCurrentMode: jest.fn(() => mode),
      getSourceDisplaySetId: jest.fn(() => Object.keys(slabThicknesses)[0]),
      getDefaultVOIRange: jest.fn(),
      getDisplaySets: jest.fn(() =>
        Object.keys(slabThicknesses).map((displaySetId) => ({ displaySetId }))
      ),
      getDisplaySetAppearance: jest.fn((displaySetId) =>
        presentations.get(displaySetId)
      ),
      setDisplaySetAppearance: jest.fn(),
      render: jest.fn(),
    };
  }

  /** A DISPLAY_SET_APPEARANCE_CHANGED of the source display set. */
  function slabEvent(detail = {}) {
    return {
      detail: {
        role: 'source',
        cause: 'edit',
        changedKeys: ['slabThickness'],
        ...detail,
      },
    };
  }

  function syncSlab(sourceViewport, targetViewport, detail) {
    getRenderingEngine.mockReturnValue({
      getViewport: jest.fn((id) =>
        id === 'source' ? sourceViewport : targetViewport
      ),
    });

    slabThicknessSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're', viewportId: 'source' },
      { renderingEngineId: 're', viewportId: 'target' },
      slabEvent(detail)
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('gives the slab of the source display set to each display set of the target whose slab differs, and renders', () => {
    const sourceViewport = makeSlabViewport({ ct: 5 });
    const targetViewport = makeSlabViewport({ ct: 1, pt: 5, seg: undefined });

    syncSlab(sourceViewport, targetViewport);

    expect(targetViewport.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { slabThickness: 5 }],
      ['seg', { slabThickness: 5 }],
    ]);
    expect(targetViewport.render).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a change that leaves the slab, for a default and for an overlay', () => {
    const sourceViewport = makeSlabViewport({ ct: 5 });
    const targetViewport = makeSlabViewport({ ct: 1 });

    syncSlab(sourceViewport, targetViewport, { changedKeys: ['voiRange'] });
    syncSlab(sourceViewport, targetViewport, { cause: 'default' });
    syncSlab(sourceViewport, targetViewport, { role: 'overlay' });

    expect(targetViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('gives the slab of a mount, which a caller set, as a slab has no default', () => {
    const sourceViewport = makeSlabViewport({ ct: 5 });
    const targetViewport = makeSlabViewport({ ct: 1 });

    syncSlab(sourceViewport, targetViewport, { cause: 'mount' });

    expect(targetViewport.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { slabThickness: 5 }],
    ]);
  });

  it('does nothing when every display set of the target has the slab of the source', () => {
    const sourceViewport = makeSlabViewport({ ct: 5 });
    const targetViewport = makeSlabViewport({ ct: 5, pt: 5 });

    syncSlab(sourceViewport, targetViewport);

    expect(targetViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('does nothing for a source that shows a stack, which draws no slab', () => {
    const sourceViewport = makeSlabViewport({ stack: undefined }, 'stack');
    const targetViewport = makeSlabViewport({ ct: 5 });

    syncSlab(sourceViewport, targetViewport);

    expect(targetViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('clears the slab of the target for a volume source without a slab', () => {
    const sourceViewport = makeSlabViewport({ ct: undefined });
    const targetViewport = makeSlabViewport({ ct: 5 });

    syncSlab(sourceViewport, targetViewport);

    expect(targetViewport.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { slabThickness: undefined }],
    ]);
  });

  it('does nothing when the source viewport has no display set presentation', () => {
    const targetViewport = makeSlabViewport({ ct: 1 });

    syncSlab({ render: jest.fn() }, targetViewport);

    expect(targetViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('does not throw for a target without display set presentation', () => {
    const targetViewport = { render: jest.fn() };

    expect(() =>
      syncSlab(makeSlabViewport({ ct: 5 }), targetViewport)
    ).not.toThrow();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('reads the source from its own rendering engine when the target is in another one', () => {
    const sourceViewport = makeSlabViewport({ ct: 5 });
    const targetViewport = makeSlabViewport({ ct: 1 });
    const engines = {
      engineA: {
        getViewport: (id) => (id === 'source' ? sourceViewport : undefined),
      },
      engineB: {
        getViewport: (id) => (id === 'target' ? targetViewport : undefined),
      },
    };

    getRenderingEngine.mockImplementation((id) => engines[id]);
    slabThicknessSyncCallback(
      NO_GROUP,
      { renderingEngineId: 'engineA', viewportId: 'source' },
      { renderingEngineId: 'engineB', viewportId: 'target' },
      slabEvent()
    );

    expect(sourceViewport.getDisplaySetAppearance).toHaveBeenCalled();
    expect(targetViewport.setDisplaySetAppearance.mock.calls).toEqual([
      ['ct', { slabThickness: 5 }],
    ]);
  });

  it('does nothing, and does not throw, when the source or the target viewport is disabled', () => {
    const sourceViewport = makeSlabViewport({ ct: 5 });
    const targetViewport = makeSlabViewport({ ct: 1 });

    expect(() => syncSlab(undefined, targetViewport)).not.toThrow();
    expect(() => syncSlab(sourceViewport, undefined)).not.toThrow();
    expect(targetViewport.setDisplaySetAppearance).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('does nothing while the rendering engine of the target does not exist', () => {
    getRenderingEngine.mockReturnValue(undefined);

    expect(() =>
      slabThicknessSyncCallback(
        NO_GROUP,
        { renderingEngineId: 're', viewportId: 'source' },
        { renderingEngineId: 're', viewportId: 'target' },
        slabEvent()
      )
    ).not.toThrow();
  });
});

describe('viewFramingSyncCallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    viewportProjection.getFraming.mockReturnValue(undefined);
    viewportProjection.withFraming.mockReturnValue(undefined);
  });

  it('applies the source presentation to the target and renders', () => {
    const presentation = { zoom: 1.5 };
    const nextViewState = { zoom: 1.5, resolved: true };
    const sourceViewport = {};
    viewportProjection.getFraming.mockImplementation((viewport) =>
      viewport === sourceViewport ? presentation : { zoom: 1 }
    );
    viewportProjection.withFraming.mockReturnValue(nextViewState);

    const targetViewport = {
      setViewState: jest.fn(),
      render: jest.fn(),
    };
    getRenderingEngine.mockReturnValue({
      getViewport: jest.fn((id) =>
        id === 'source' ? sourceViewport : targetViewport
      ),
    });

    viewFramingSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're', viewportId: 'source' },
      { renderingEngineId: 're', viewportId: 'target' },
      {},
      { viewFraming: { zoom: true } }
    );

    expect(viewportProjection.getFraming).toHaveBeenCalledWith(sourceViewport, {
      selector: { zoom: true },
    });
    expect(viewportProjection.withFraming).toHaveBeenCalledWith(
      targetViewport,
      presentation,
      undefined,
      undefined
    );
    expect(targetViewport.setViewState).toHaveBeenCalledWith(nextViewState);
    expect(targetViewport.render).toHaveBeenCalledTimes(1);
  });

  it('reads the source from its own rendering engine when the target is a viewport with the same id in another one', () => {
    const presentation = { zoom: 2 };
    viewportProjection.getFraming.mockImplementation((viewport) =>
      viewport === sourceViewport ? presentation : { zoom: 1 }
    );
    viewportProjection.withFraming.mockImplementation(
      (_viewport, appliedPresentation) => ({ ...appliedPresentation })
    );

    const sourceViewport = {};
    const targetViewport = {
      setViewState: jest.fn(),
      render: jest.fn(),
    };
    const engines = {
      engineA: {
        getViewport: (id) => (id === 'vp' ? sourceViewport : undefined),
      },
      engineB: {
        getViewport: (id) => (id === 'vp' ? targetViewport : undefined),
      },
    };

    getRenderingEngine.mockImplementation((id) => engines[id]);
    viewFramingSyncCallback(
      NO_GROUP,
      { renderingEngineId: 'engineA', viewportId: 'vp' },
      { renderingEngineId: 'engineB', viewportId: 'vp' },
      {},
      { viewFraming: { zoom: true } }
    );

    expect(viewportProjection.getFraming).toHaveBeenCalledWith(sourceViewport, {
      selector: { zoom: true },
    });
    expect(targetViewport.setViewState).toHaveBeenCalledWith({ zoom: 2 });
    expect(targetViewport.render).toHaveBeenCalledTimes(1);
  });

  it('does not render when there is no presentation to apply', () => {
    const sourceViewport = {};
    const targetViewport = {
      setViewState: jest.fn(),
      render: jest.fn(),
    };
    getRenderingEngine.mockReturnValue({
      getViewport: jest.fn((id) =>
        id === 'source' ? sourceViewport : targetViewport
      ),
    });

    viewFramingSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're', viewportId: 'source' },
      { renderingEngineId: 're', viewportId: 'target' }
    );

    expect(targetViewport.setViewState).not.toHaveBeenCalled();
    expect(targetViewport.render).not.toHaveBeenCalled();
  });

  it('uses setViewState when the projection registry resolves a Generic view state', () => {
    const presentation = { rotation: 90 };
    const nextViewState = { rotation: 90, resolved: true };
    const sourceViewport = {};
    viewportProjection.getFraming.mockImplementation((viewport) =>
      viewport === sourceViewport ? presentation : { rotation: 0 }
    );
    viewportProjection.withFraming.mockReturnValue(nextViewState);

    const targetViewport = {
      setViewState: jest.fn(),
      render: jest.fn(),
    };
    getRenderingEngine.mockReturnValue({
      getViewport: jest.fn((id) =>
        id === 'source' ? sourceViewport : targetViewport
      ),
    });

    viewFramingSyncCallback(
      NO_GROUP,
      { renderingEngineId: 're', viewportId: 'source' },
      { renderingEngineId: 're', viewportId: 'target' }
    );

    expect(targetViewport.setViewState).toHaveBeenCalledWith(nextViewState);
    expect(targetViewport.render).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the rendering engine of the target does not exist', () => {
    getRenderingEngine.mockReturnValue(undefined);

    expect(() =>
      viewFramingSyncCallback(
        NO_GROUP,
        { renderingEngineId: 're', viewportId: 'source' },
        { renderingEngineId: 're', viewportId: 'target' }
      )
    ).not.toThrow();
  });
});

describe('the zoom and pan and the view framing synchronizers at a mount and at a change (row 330)', () => {
  const SOURCE = { renderingEngineId: 're', viewportId: 'source' };
  const TARGET = { renderingEngineId: 're', viewportId: 'target' };
  const GROUP = { renderingEngineId: 're', viewportId: 'group' };
  const CALLBACKS = [
    ['zoom and pan', zoomPanSyncCallback, undefined],
    [
      'view framing',
      viewFramingSyncCallback,
      { viewFraming: { zoom: true, pan: true } },
    ],
  ];

  /** A camera of a planar view along the axial normal. */
  function makeCamera({ focalPoint = [0, 0, 0], parallelScale = 100 } = {}) {
    return {
      focalPoint,
      viewPlaneNormal: [0, 0, 1],
      viewUp: [0, -1, 0],
      parallelScale,
    };
  }

  /**
   * A stand-in of a viewport of any family with a zoom and a pan against its
   * fit (`framing`), that shows data unless `empty`. `setViewState` records
   * what it is given.
   */
  function makeViewport({ framing, empty = false, type = 'planar' }) {
    return {
      type,
      framing,
      getDisplaySets: jest.fn(() => (empty ? [] : [{ displaySetId: 'ds' }])),
      setViewState: jest.fn(),
      render: jest.fn(),
    };
  }

  /**
   * A synchronizer whose targets are the viewports given, in that order, and
   * the rendering engine that holds the stand-ins by viewport id.
   */
  function makeGroup(viewports, targets) {
    viewportProjection.getFraming.mockImplementation(
      (viewport) => viewport.framing
    );
    viewportProjection.withFraming.mockImplementation((_viewport, framing) => ({
      ...framing,
    }));
    getRenderingEngine.mockImplementation(() => ({
      getViewport: jest.fn((viewportId) => viewports[viewportId]),
    }));

    const entries = targets.map((id) => ({ ...id }));

    return { getTargetViewports: () => entries, getOptions: () => undefined };
  }

  /** Runs one camera event of a source for each target, as `fireEvent`. */
  function fire(callback, options, synchronizer, sourceId, event) {
    synchronizer
      .getTargetViewports()
      .filter((id) => id.viewportId !== sourceId.viewportId)
      .forEach((targetId) =>
        callback(synchronizer, sourceId, targetId, event, options)
      );
  }

  /** The event of a mount: the camera it opens with, as both cameras. */
  function mountEvent(camera = makeCamera()) {
    return {
      detail: { cause: 'mount', camera, previousCamera: { ...camera } },
    };
  }

  /** The event of a zoom: another parallel scale. */
  function zoomEvent() {
    return {
      detail: {
        camera: makeCamera({ parallelScale: 50 }),
        previousCamera: makeCamera(),
      },
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    viewportProjection.getFraming.mockImplementation(() => undefined);
    viewportProjection.withFraming.mockImplementation(() => undefined);
  });

  describe.each(CALLBACKS)(
    'the %s synchronizer',
    (_name, callback, options) => {
      it('gives a pane that mounts the zoom and the pan of the first pane of the group in step, and writes no other pane', () => {
        const group = makeViewport({ framing: { zoom: 2, pan: [10, -4] } });
        const target = makeViewport({ framing: { zoom: 2, pan: [10, -4] } });
        const source = makeViewport({ framing: { zoom: 1, pan: [0, 0] } });
        const synchronizer = makeGroup({ group, target, source }, [
          GROUP,
          TARGET,
          SOURCE,
        ]);

        fire(callback, options, synchronizer, GROUP, zoomEvent());
        target.setViewState.mockClear();
        source.setViewState.mockClear();
        source.framing = { zoom: 1, pan: [0, 0] };
        fire(callback, options, synchronizer, SOURCE, mountEvent());

        expect(group.setViewState).not.toHaveBeenCalled();
        expect(target.setViewState).not.toHaveBeenCalled();
        expect(source.setViewState).toHaveBeenCalledTimes(1);
        expect(source.setViewState).toHaveBeenCalledWith({
          zoom: 2,
          pan: [10, -4],
        });
      });

      it('gives a pane that joins a group of one placed pane, which no event put in step, the zoom and the pan of that pane', () => {
        const placed = makeViewport({ framing: { zoom: 3, pan: [5, 5] } });
        const source = makeViewport({ framing: { zoom: 1, pan: [0, 0] } });
        const synchronizer = makeGroup({ group: placed, source }, [
          GROUP,
          SOURCE,
        ]);

        fire(callback, options, synchronizer, SOURCE, mountEvent());

        expect(placed.setViewState).not.toHaveBeenCalled();
        expect(source.setViewState).toHaveBeenCalledTimes(1);
        expect(source.setViewState).toHaveBeenCalledWith({
          zoom: 3,
          pan: [5, 5],
        });
      });

      it('lets a pane that mounts keep its own zoom and pan, and writes no pane, when no other pane shows data or several placed panes none of which is in step', () => {
        const lonely = makeViewport({ framing: { zoom: 1, pan: [0, 0] } });
        const emptyPane = makeViewport({
          framing: { zoom: 2, pan: [1, 1] },
          empty: true,
        });

        fire(
          callback,
          options,
          makeGroup({ source: lonely, target: emptyPane }, [SOURCE, TARGET]),
          SOURCE,
          mountEvent()
        );

        expect(lonely.setViewState).not.toHaveBeenCalled();
        expect(emptyPane.setViewState).not.toHaveBeenCalled();

        const placed = [
          makeViewport({ framing: { zoom: 2, pan: [1, 1] } }),
          makeViewport({ framing: { zoom: 4, pan: [2, 2] } }),
        ];
        const source = makeViewport({ framing: { zoom: 1, pan: [0, 0] } });

        fire(
          callback,
          options,
          makeGroup({ group: placed[0], target: placed[1], source }, [
            GROUP,
            TARGET,
            SOURCE,
          ]),
          SOURCE,
          mountEvent()
        );

        [source, ...placed].forEach((viewport) =>
          expect(viewport.setViewState).not.toHaveBeenCalled()
        );
      });

      it('gives a 3D pane that mounts the zoom and the pan of the group, as a planar pane', () => {
        const group = makeViewport({ framing: { zoom: 2, pan: [3, 0] } });
        const source = makeViewport({
          framing: { zoom: 1, pan: [0, 0] },
          type: 'volume3d',
        });
        const synchronizer = makeGroup({ group, source }, [GROUP, SOURCE]);

        fire(callback, options, synchronizer, GROUP, zoomEvent());
        source.setViewState.mockClear();
        source.framing = { zoom: 1, pan: [0, 0] };
        fire(callback, options, synchronizer, SOURCE, mountEvent());

        expect(group.setViewState).not.toHaveBeenCalled();
        expect(source.setViewState).toHaveBeenCalledTimes(1);
        expect(source.setViewState).toHaveBeenCalledWith({
          zoom: 2,
          pan: [3, 0],
        });
      });

      it('still gives every target the zoom and the pan of a source whose camera changed', () => {
        const group = makeViewport({ framing: { zoom: 1, pan: [0, 0] } });
        const target = makeViewport({ framing: { zoom: 1, pan: [0, 0] } });
        const source = makeViewport({ framing: { zoom: 2.5, pan: [7, 1] } });
        const synchronizer = makeGroup({ group, target, source }, [
          GROUP,
          TARGET,
          SOURCE,
        ]);

        fire(callback, options, synchronizer, SOURCE, zoomEvent());

        [group, target].forEach((viewport) =>
          expect(viewport.setViewState).toHaveBeenCalledWith({
            zoom: 2.5,
            pan: [7, 1],
          })
        );
        expect(source.setViewState).not.toHaveBeenCalled();
      });
    }
  );
});

describe('areViewportsCoplanar', () => {
  const makeViewport = (viewPlaneNormal) => ({
    getViewReference: () => ({ viewPlaneNormal }),
    getResolvedView: () => ({ toICamera: () => ({ viewPlaneNormal }) }),
  });

  it('returns true for viewports with the same normal', () => {
    expect(
      areViewportsCoplanar(makeViewport([0, 0, 1]), makeViewport([0, 0, 1]))
    ).toBe(true);
  });

  it('treats antiparallel (opposite-sign) normals as coplanar', () => {
    expect(
      areViewportsCoplanar(makeViewport([0, 0, 1]), makeViewport([0, 0, -1]))
    ).toBe(true);
  });

  it('returns false for perpendicular normals', () => {
    expect(
      areViewportsCoplanar(makeViewport([0, 0, 1]), makeViewport([1, 0, 0]))
    ).toBe(false);
  });

  it('returns false for normals beyond the 0.9 dot-product tolerance', () => {
    // dot([0,0,1], [0, 0.5, 0.866]) === 0.866, which is < 0.9
    expect(
      areViewportsCoplanar(
        makeViewport([0, 0, 1]),
        makeViewport([0, 0.5, 0.866])
      )
    ).toBe(false);
  });

  it('returns true for normals within the 0.9 dot-product tolerance', () => {
    // dot([0,0,1], [0, 0.3, 0.9539]) === 0.9539, which is > 0.9
    expect(
      areViewportsCoplanar(
        makeViewport([0, 0, 1]),
        makeViewport([0, 0.3, 0.9539])
      )
    ).toBe(true);
  });
});

describe('What an event of a source asks of the synchronizers that link views', () => {
  const camera = {
    focalPoint: [1, 2, 3],
    viewPlaneNormal: [0, 0, 1],
    viewUp: [0, -1, 0],
    parallelScale: 100,
  };
  const cameraEvent = (cause, change = {}) => ({
    type: 'CORNERSTONE_CAMERA_MODIFIED',
    detail: { cause, previousCamera: camera, camera: { ...camera, ...change } },
  });
  const newImage = (cause, image) => ({
    type: 'CORNERSTONE_NEW_IMAGE',
    detail: { cause, image },
  });
  const IMAGE = { imageId: 'image' };

  it.each([
    ['a mount', cameraEvent('mount'), 'join'],
    ['a resize', cameraEvent('resize'), 'join'],
    [
      'a stack that is asked for an image',
      cameraEvent('imageRequest'),
      undefined,
    ],
    ['another image of a stack', newImage('navigation', IMAGE), 'scroll'],
    ['the first image of a stack', newImage('mount', IMAGE), undefined],
    ['a better stage of the image', newImage('betterStage', IMAGE), undefined],
    ['another slice of a volume', newImage('navigation'), undefined],
    [
      'the camera of a volume that scrolls',
      cameraEvent('view', { focalPoint: [1, 2, 4] }),
      'scroll',
    ],
    ['a pan', cameraEvent('view', { focalPoint: [2, 2, 3] }), 'view'],
    ['a zoom', cameraEvent('view', { parallelScale: 50 }), 'view'],
    [
      'a scroll with a zoom',
      cameraEvent('view', { focalPoint: [1, 2, 4], parallelScale: 50 }),
      'view',
    ],
    ['a view change that keeps the camera', cameraEvent('view'), 'view'],
    ['an event that names no cause', cameraEvent(undefined), 'view'],
    ['no event', undefined, 'view'],
  ])('%s', (_name, event, change) => {
    expect(getSourceChange(event)).toBe(change);
  });

  it('tells the image that a stack was asked for from one that it went to itself', () => {
    const sync = new Synchronizer('sync', 'my-event', jest.fn());
    const stack = { renderingEngineId: 're', viewportId: 'stack' };

    sync.addTarget(stack);
    expect(isAskedImage(sync, stack, 4)).toBe(false);

    setAskedImage(sync, stack, 4);
    // Once for each target of the event.
    expect(isAskedImage(sync, stack, 4)).toBe(true);
    expect(isAskedImage(sync, stack, 4)).toBe(true);

    expect(isAskedImage(sync, stack, 7)).toBe(false);
    expect(isAskedImage(sync, stack, 4)).toBe(false);

    setAskedImage(sync, stack, 4);
    sync.removeTarget(stack);
    sync.addTarget(stack);
    expect(isAskedImage(sync, stack, 4)).toBe(false);
  });

  it('compares the fields of a framing within the rounding of a copy', () => {
    const framing = { zoom: 2, pan: [10, -4] };

    expect(isSameFraming(framing, { zoom: 2, pan: [10, -4.00002] })).toBe(true);
    expect(isSameFraming(framing, { zoom: 2, pan: [10, -4.01] })).toBe(false);
    expect(isSameFraming({ zoom: 2 }, { zoom: 2, pan: [1, 1] })).toBe(true);
    expect(isSameFraming(framing, { zoom: 2 })).toBe(false);
    expect(isSameFraming(framing, undefined)).toBe(false);
    expect(isSameFraming({ flipHorizontal: true }, {})).toBe(false);
  });
});

describe('A viewport that leaves a group and comes back', () => {
  const ids = (viewportId) => ({ renderingEngineId: 're', viewportId });

  it('is not the group for a pane that mounts, until it is in step again', () => {
    const viewports = Object.fromEntries(
      ['a', 'b', 'joining'].map((id) => [
        id,
        {
          framing: { zoom: id === 'a' ? 5 : 1, pan: [0, 0] },
          getDisplaySets: () => [{ displaySetId: id }],
          setViewState: jest.fn(function (viewState) {
            this.framing = viewState;
          }),
          render: jest.fn(),
        },
      ])
    );

    viewportProjection.getFraming.mockImplementation(({ framing }) => framing);
    viewportProjection.withFraming.mockImplementation((_viewport, framing) => ({
      ...framing,
    }));
    getRenderingEngine.mockImplementation(() => ({
      getViewport: (id) => viewports[id],
    }));

    const sync = new Synchronizer('sync', 'my-event', zoomPanSyncCallback);

    ['a', 'b', 'joining'].forEach((id) => sync.addTarget(ids(id)));
    zoomPanSyncCallback(sync, ids('a'), ids('b'), {
      detail: { cause: 'view' },
    });
    expect(viewports.b.framing.zoom).toBe(5);

    // `a` leaves, zooms on its own and comes back.
    sync.removeTarget(ids('a'));
    viewports.a.framing = { zoom: 9, pan: [0, 0] };
    sync.addTarget(ids('a'));

    const mount = { detail: { cause: 'mount' } };

    ['b', 'a'].forEach((id) =>
      zoomPanSyncCallback(sync, ids('joining'), ids(id), mount)
    );
    expect(viewports.joining.framing.zoom).toBe(5);

    viewportProjection.getFraming.mockImplementation(() => undefined);
    viewportProjection.withFraming.mockImplementation(() => undefined);
  });
});
