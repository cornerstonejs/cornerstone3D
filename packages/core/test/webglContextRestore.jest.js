import {
  describe,
  it,
  expect,
  jest,
  afterEach,
  beforeEach,
} from '@jest/globals';
import vtkStreamingOpenGLTexture from '../src/RenderingEngine/vtkClasses/vtkStreamingOpenGLTexture';
import {
  attachWebGLContextEvents,
  isWebGLContextLost,
  releaseLostContextResources,
  WEBGL_CONTEXT_RESTORE_WAIT_MS,
  WEBGL_RELOAD_GRACE_MS,
} from '../src/RenderingEngine/helpers/attachWebGLContextEvents';
import volumeTextureStore from '../src/cache/volumeTextureStore';
import WebGLContextPool from '../src/RenderingEngine/WebGLContextPool';
import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import TiledRenderingEngine from '../src/RenderingEngine/TiledRenderingEngine';
import eventTarget from '../src/eventTarget';
import Events from '../src/enums/Events';
import ViewportType from '../src/enums/ViewportType';
import {
  acknowledgeGpuMemoryFailure,
  getLastGpuMemoryFailure,
  reportGpuMemoryFailure,
} from '../src/utilities/gpuMemoryFailures';
import {
  endWebGLBlock,
  resetWebGLAvailability,
  startWebGLBlock,
} from '../src/utilities/webglAvailability';

const VOLUME_ID = 'webglContextRestore:volume';

jest.mock('../src/RenderingEngine/vtkClasses', () => {
  const actual = jest.requireActual('../src/RenderingEngine/vtkClasses');

  return {
    ...actual,
    vtkOffscreenMultiRenderWindow: {
      newInstance: () => {
        const canvas = globalThis.document.createElement('canvas');
        const openGLRenderWindow = {
          getCanvas: () => canvas,
          getContext: () => null,
          getInitialized: () => false,
          isDeleted: () => false,
        };

        return {
          getOpenGLRenderWindow: () => openGLRenderWindow,
          setContainer: () => undefined,
          delete: () => undefined,
        };
      },
    },
  };
});

function fakeGl() {
  return {
    isContextLost: jest.fn(() => false),
    deleteTexture: jest.fn(),
    activeTexture: jest.fn(),
    TEXTURE0: 0,
  };
}

function fakeOpenGLRenderWindow({ initialized = true, canvas } = {}) {
  const gl = fakeGl();
  const children = [{ id: 'renderer-node-1' }, { id: 'renderer-node-2' }];
  const forwardPass = { isA: (name) => name === 'vtkForwardPass' };
  const customPass = { isA: () => false };
  const window = {
    gl,
    children,
    forwardPass,
    customPass,
    passes: [forwardPass, customPass],
    getCanvas: () => canvas,
    getContext: () => gl,
    getInitialized: jest.fn(() => initialized),
    setInitialized: jest.fn(),
    isDeleted: () => false,
    releaseGraphicsResources: jest.fn(),
    getChildren: () => children,
    removeNode: jest.fn((child) => {
      children.splice(children.indexOf(child), 1);

      return true;
    }),
    getRenderPasses: () => window.passes,
    setRenderPasses: jest.fn((passes) => {
      window.passes = passes;

      return true;
    }),
    activateTexture: jest.fn(),
    deactivateTexture: jest.fn(),
  };

  return window;
}

function fakeOffscreen(openGLRenderWindow) {
  return { getOpenGLRenderWindow: () => openGLRenderWindow };
}

function uploadedTexture(openGLRenderWindow) {
  return vtkStreamingOpenGLTexture.newInstance({
    handle: 7,
    context: openGLRenderWindow.gl,
    _openGLRenderWindow: openGLRenderWindow,
    width: 4,
    height: 4,
    depth: 3,
    allocatedGPUMemoryInBytes: 96,
  });
}

function provisionTextureSet(texture) {
  return volumeTextureStore.provision({
    volumeId: VOLUME_ID,
    name: 'full',
    volumeGrid: {
      dimensions: [4, 4, 3],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    },
    grids: [
      {
        dimensions: [4, 4, 3],
        spacing: [1, 1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      },
    ],
    createTexture: () => texture,
  });
}

afterEach(() => {
  volumeTextureStore.evictVolume(VOLUME_ID);
});

describe('streaming texture after a context restore', () => {
  it('drops the storage of its own window, so the next build allocates and refills it', () => {
    const openGLRenderWindow = fakeOpenGLRenderWindow();
    const texture = uploadedTexture(openGLRenderWindow);

    expect(texture.releaseLostContextResources(openGLRenderWindow)).toBe(true);
    expect(texture.getHandle()).toBe(0);
    expect(texture.getAllocatedGPUMemoryInBytes()).toBe(0);
    expect(texture.getTextureParameters().width).toBe(0);
    expect(openGLRenderWindow.gl.deleteTexture).toHaveBeenCalledWith(7);
  });

  it('keeps the storage that it holds in another window', () => {
    const openGLRenderWindow = fakeOpenGLRenderWindow();
    const texture = uploadedTexture(openGLRenderWindow);

    expect(texture.releaseLostContextResources(fakeOpenGLRenderWindow())).toBe(
      false
    );
    expect(texture.getHandle()).toBe(7);
    expect(texture.getAllocatedGPUMemoryInBytes()).toBe(96);
  });
});

describe('releaseLostContextResources', () => {
  it('drops the GL objects of the window and the streaming textures it holds', () => {
    const openGLRenderWindow = fakeOpenGLRenderWindow();
    const otherWindow = fakeOpenGLRenderWindow();
    const texture = uploadedTexture(openGLRenderWindow);
    const otherTexture = uploadedTexture(otherWindow);

    provisionTextureSet(texture);
    volumeTextureStore.provision({
      volumeId: VOLUME_ID,
      name: 'other',
      volumeGrid: {
        dimensions: [4, 4, 3],
        spacing: [1, 1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      },
      grids: [
        {
          dimensions: [4, 4, 3],
          spacing: [1, 1, 1],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        },
      ],
      createTexture: () => otherTexture,
    });

    releaseLostContextResources(fakeOffscreen(openGLRenderWindow));

    expect(texture.getHandle()).toBe(0);
    expect(otherTexture.getHandle()).toBe(7);
    expect(openGLRenderWindow.releaseGraphicsResources).toHaveBeenCalledTimes(
      1
    );
    expect(openGLRenderWindow.removeNode).toHaveBeenCalledTimes(2);
    expect(openGLRenderWindow.children).toEqual([]);
    expect(openGLRenderWindow.passes[0]).not.toBe(
      openGLRenderWindow.forwardPass
    );
    expect(openGLRenderWindow.passes[0].isA('vtkForwardPass')).toBe(true);
    expect(openGLRenderWindow.passes[1]).toBe(openGLRenderWindow.customPass);
    expect(openGLRenderWindow.setInitialized).toHaveBeenCalledWith(false);
  });

  it('does nothing for a window that never drew', () => {
    const openGLRenderWindow = fakeOpenGLRenderWindow({ initialized: false });

    releaseLostContextResources(fakeOffscreen(openGLRenderWindow));

    expect(openGLRenderWindow.releaseGraphicsResources).not.toHaveBeenCalled();
    expect(openGLRenderWindow.removeNode).not.toHaveBeenCalled();
    expect(openGLRenderWindow.setInitialized).not.toHaveBeenCalled();
  });
});

describe('attachWebGLContextEvents', () => {
  it('requests recovery once during the grace period and cancels it on restore or teardown', () => {
    jest.useFakeTimers();
    const canvas = document.createElement('canvas');
    const window = fakeOpenGLRenderWindow({ initialized: false, canvas });
    window.requestContextRestore = jest.fn();
    const detach = attachWebGLContextEvents(fakeOffscreen(window), 'test');
    const half = WEBGL_CONTEXT_RESTORE_WAIT_MS / 2;
    try {
      canvas.dispatchEvent(new Event('webglcontextlost'));
      jest.advanceTimersByTime(half - 1);
      expect(window.requestContextRestore).not.toHaveBeenCalled();
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      jest.advanceTimersByTime(half);
      expect(window.requestContextRestore).not.toHaveBeenCalled();

      canvas.dispatchEvent(new Event('webglcontextlost'));
      jest.advanceTimersByTime(half);
      expect(window.requestContextRestore).toHaveBeenCalledTimes(1);
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      canvas.dispatchEvent(new Event('webglcontextlost'));
      detach();
      jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);
      expect(window.requestContextRestore).toHaveBeenCalledTimes(1);
    } finally {
      detach();
      jest.useRealTimers();
    }
  });

  it('drops the GL objects, fires the event and asks for a render on every restore', () => {
    const canvas = document.createElement('canvas');
    const openGLRenderWindow = fakeOpenGLRenderWindow({ canvas });
    const texture = uploadedTexture(openGLRenderWindow);
    const onContextRestored = jest.fn();
    const restoredEvents = [];
    const lostEvents = [];
    const onRestoredEvent = (evt) => restoredEvents.push(evt.detail);
    const onLostEvent = (evt) => lostEvents.push(evt.detail);

    provisionTextureSet(texture);
    eventTarget.addEventListener(
      Events.WEBGL_CONTEXT_RESTORED,
      onRestoredEvent
    );
    eventTarget.addEventListener(Events.WEBGL_CONTEXT_LOST, onLostEvent);

    const detach = attachWebGLContextEvents(
      fakeOffscreen(openGLRenderWindow),
      'engine-1',
      2,
      onContextRestored
    );

    canvas.dispatchEvent(new Event('webglcontextlost'));

    expect(lostEvents).toEqual([
      { renderingEngineId: 'engine-1', contextIndex: 2 },
    ]);
    expect(onContextRestored).not.toHaveBeenCalled();
    expect(texture.getHandle()).toBe(7);

    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(texture.getHandle()).toBe(0);
    expect(restoredEvents).toEqual([
      { renderingEngineId: 'engine-1', contextIndex: 2 },
    ]);
    expect(onContextRestored).toHaveBeenCalledTimes(1);

    canvas.dispatchEvent(new Event('webglcontextlost'));
    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(onContextRestored).toHaveBeenCalledTimes(2);
    expect(openGLRenderWindow.releaseGraphicsResources).toHaveBeenCalledTimes(
      2
    );

    detach();
    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(onContextRestored).toHaveBeenCalledTimes(2);
    expect(restoredEvents).toHaveLength(2);

    eventTarget.removeEventListener(
      Events.WEBGL_CONTEXT_RESTORED,
      onRestoredEvent
    );
    eventTarget.removeEventListener(Events.WEBGL_CONTEXT_LOST, onLostEvent);
  });

  it('reads the lost state from the context of the window', () => {
    const openGLRenderWindow = fakeOpenGLRenderWindow();

    expect(isWebGLContextLost(fakeOffscreen(openGLRenderWindow))).toBe(false);

    openGLRenderWindow.gl.isContextLost.mockReturnValue(true);

    expect(isWebGLContextLost(fakeOffscreen(openGLRenderWindow))).toBe(true);
    expect(isWebGLContextLost(undefined)).toBe(false);
    expect(isWebGLContextLost(fakeOffscreen({ getContext: () => null }))).toBe(
      false
    );
  });
});

describe('a lost context that does not come back', () => {
  let detach;
  let failures;
  let timeouts;
  let restores;
  let visibility;
  const onFailure = (event) => failures.push(event.detail);
  const onTimeout = (event) => timeouts.push(event.detail);
  const onRestored = (event) => restores.push(event.detail);
  const setVisibility = (state) => {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    resetWebGLAvailability();
    failures = [];
    timeouts = [];
    restores = [];
    visibility = jest
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    eventTarget.addEventListener(Events.GPU_MEMORY_FAILURE, onFailure);
    eventTarget.addEventListener(
      Events.WEBGL_CONTEXT_RESTORE_TIMEOUT,
      onTimeout
    );
    eventTarget.addEventListener(Events.WEBGL_CONTEXT_RESTORED, onRestored);
  });

  afterEach(() => {
    detach?.();
    eventTarget.removeEventListener(Events.GPU_MEMORY_FAILURE, onFailure);
    eventTarget.removeEventListener(
      Events.WEBGL_CONTEXT_RESTORE_TIMEOUT,
      onTimeout
    );
    eventTarget.removeEventListener(Events.WEBGL_CONTEXT_RESTORED, onRestored);
    visibility.mockRestore();
    acknowledgeGpuMemoryFailure();
    resetWebGLAvailability();
    window.localStorage.clear();
    jest.useRealTimers();
  });

  /**
   * Loses the context of a window that cannot ask for it back (no
   * `requestContextRestore`, as outside iOS), and reports the loss as a GPU
   * memory failure, as the allocation tracker does for a large upload.
   */
  function lose(onContextRestored = undefined) {
    const canvas = document.createElement('canvas');
    const openGLRenderWindow = fakeOpenGLRenderWindow({ canvas });
    detach = attachWebGLContextEvents(
      fakeOffscreen(openGLRenderWindow),
      'engine-1',
      2,
      onContextRestored
    );
    openGLRenderWindow.gl.isContextLost.mockReturnValue(true);
    canvas.dispatchEvent(new Event('webglcontextlost'));
    reportGpuMemoryFailure({
      kind: 'contextLost',
      failedBytes: 2 * 1024 ** 3,
      renderingEngineId: 'engine-1',
      contextIndex: 2,
    });

    return {
      restore: () => {
        openGLRenderWindow.gl.isContextLost.mockReturnValue(false);
        canvas.dispatchEvent(new Event('webglcontextrestored'));
      },
    };
  }

  /** Runs the restore wait, after which the canvas fallback starts. */
  const startFallback = () =>
    jest.advanceTimersByTime(WEBGL_CONTEXT_RESTORE_WAIT_MS);

  it('times out ten seconds after its canvas fallback started, twelve after the loss, once', () => {
    lose();
    startFallback();
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS - 1);
    expect(timeouts).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(WEBGL_CONTEXT_RESTORE_WAIT_MS + WEBGL_RELOAD_GRACE_MS).toBe(12_000);
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0]).toMatchObject({
      kind: 'contextLost',
      at: failures[0].at,
      mustReload: true,
      renderingEngineId: 'engine-1',
      contextIndex: 2,
    });
    jest.advanceTimersByTime(10 * WEBGL_RELOAD_GRACE_MS);
    expect(timeouts).toHaveLength(1);
    // The failure itself fired once, and never says to reload.
    expect(failures.map(({ mustReload }) => mustReload)).toEqual([false]);
  });

  it('does not time out for a context that comes back a moment before the deadline', () => {
    const { restore } = lose();
    startFallback();
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS - 1);
    restore();
    jest.advanceTimersByTime(10 * WEBGL_RELOAD_GRACE_MS);
    expect(timeouts).toEqual([]);
    expect(restores).toHaveLength(1);
    expect(getLastGpuMemoryFailure()).toMatchObject({ mustReload: false });
  });

  it('draws a context that comes back after the deadline, and takes the advice to reload back', () => {
    const onContextRestored = jest.fn();
    const { restore } = lose(onContextRestored);
    startFallback();
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS);
    expect(timeouts).toHaveLength(1);
    expect(getLastGpuMemoryFailure()).toBe(timeouts[0]);
    restore();
    expect(restores).toEqual([
      { renderingEngineId: 'engine-1', contextIndex: 2 },
    ]);
    expect(onContextRestored).toHaveBeenCalledTimes(1);
    // The failure was not acknowledged, so it waits again without the advice.
    expect(getLastGpuMemoryFailure()).toBe(failures[0]);
  });

  it('takes the advice to reload back when the engine of the context goes', () => {
    lose();
    startFallback();
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS);
    expect(getLastGpuMemoryFailure()).toBe(timeouts[0]);
    detach();
    expect(getLastGpuMemoryFailure()).toBe(failures[0]);
  });

  it('starts the grace again in full after a short wait for WebGL inside it', () => {
    lose();
    startFallback();
    jest.advanceTimersByTime(3000);
    startWebGLBlock(Date.now() + 60_000, 'cooldown');
    jest.advanceTimersByTime(1000);
    endWebGLBlock('cooldown');
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS - 1);
    expect(timeouts).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(timeouts).toHaveLength(1);
  });

  it('starts the grace again in full when the page shows again after it was hidden', () => {
    lose();
    startFallback();
    jest.advanceTimersByTime(5000);
    setVisibility('hidden');
    jest.advanceTimersByTime(60_000);
    expect(timeouts).toEqual([]);
    setVisibility('visible');
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS - 1);
    expect(timeouts).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(timeouts).toHaveLength(1);
  });

  it('checks only once a wait for WebGL ends, as the browser restores no context before', () => {
    lose();
    startWebGLBlock(Date.now() + 60_000, 'cooldown');
    jest.advanceTimersByTime(30_000);
    expect(timeouts).toEqual([]);
    endWebGLBlock('cooldown');
    jest.advanceTimersByTime(WEBGL_RELOAD_GRACE_MS - 1);
    expect(timeouts).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(timeouts).toHaveLength(1);
  });
});

describe('WebGLContextPool', () => {
  it('reports the index of a restored context until it is destroyed', () => {
    const onContextRestored = jest.fn();
    const pool = new WebGLContextPool(2, 'engine-1', onContextRestored);
    const canvas = pool
      .getContextByIndex(1)
      .context.getOpenGLRenderWindow()
      .getCanvas();

    canvas.dispatchEvent(new Event('webglcontextrestored'));
    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(onContextRestored.mock.calls).toEqual([[1], [1]]);

    pool.destroy();
    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(onContextRestored).toHaveBeenCalledTimes(2);
  });
});

function contextPoolEngineStub({
  hasBeenDestroyed = false,
  lostContexts = [],
} = {}) {
  const viewports = [
    { id: 'stack-a', type: ViewportType.PLANAR },
    { id: 'planar-b', type: ViewportType.PLANAR },
    { id: 'stack-c', type: ViewportType.PLANAR },
    { id: 'video-d', type: ViewportType.VIDEO },
  ].map((viewport) => ({
    ...viewport,
    getUseCustomRenderingPipeline: () => viewport.type === ViewportType.VIDEO,
  }));
  const contextOf = { 'stack-a': 0, 'planar-b': 0, 'stack-c': 1 };
  const windows = [0, 1].map((index) =>
    fakeOffscreen({
      getContext: () => ({ isContextLost: () => lostContexts.includes(index) }),
    })
  );

  return {
    hasBeenDestroyed,
    viewports,
    renderViewports: jest.fn(),
    _getViewportsAsArray: () => viewports,
    contextPool: {
      getContextIndexForViewport: (id) => contextOf[id],
      getContextByIndex: (index) =>
        windows[index] ? { context: windows[index] } : null,
    },
  };
}

describe('ContextPoolRenderingEngine after a context restore', () => {
  const renderRestored = (engine, contextIndex) =>
    ContextPoolRenderingEngine.prototype._renderViewportsOfRestoredContext.call(
      engine,
      contextIndex
    );

  it('renders once the viewports that draw through that context', () => {
    const engine = contextPoolEngineStub();

    renderRestored(engine, 0);

    expect(engine.renderViewports).toHaveBeenCalledTimes(1);
    expect(engine.renderViewports).toHaveBeenCalledWith([
      'stack-a',
      'planar-b',
    ]);

    renderRestored(engine, 1);

    expect(engine.renderViewports).toHaveBeenLastCalledWith(['stack-c']);
  });

  it('renders nothing once destroyed', () => {
    const engine = contextPoolEngineStub({ hasBeenDestroyed: true });

    renderRestored(engine, 0);

    expect(engine.renderViewports).not.toHaveBeenCalled();
  });

  it('holds back the viewports of a lost context only', () => {
    const engine = contextPoolEngineStub({ lostContexts: [0] });
    const isLost = (viewport) =>
      ContextPoolRenderingEngine.prototype._isViewportContextLost.call(
        engine,
        viewport
      );

    expect(engine.viewports.map(isLost)).toEqual([true, true, false, false]);
  });
});

describe('TiledRenderingEngine after a context restore', () => {
  const renderRestored = (engine) =>
    TiledRenderingEngine.prototype._renderViewportsOfRestoredContext.call(
      engine
    );

  it('renders once every viewport that vtk.js draws', () => {
    const engine = contextPoolEngineStub();

    renderRestored(engine);

    expect(engine.renderViewports).toHaveBeenCalledTimes(1);
    expect(engine.renderViewports).toHaveBeenCalledWith([
      'stack-a',
      'planar-b',
      'stack-c',
    ]);
  });

  it('renders nothing once destroyed', () => {
    const engine = contextPoolEngineStub({ hasBeenDestroyed: true });

    renderRestored(engine);

    expect(engine.renderViewports).not.toHaveBeenCalled();
  });
});
