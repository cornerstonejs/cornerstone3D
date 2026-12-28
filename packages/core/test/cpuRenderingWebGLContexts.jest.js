import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';
import { MetadataModules, OrientationAxis, ViewportType } from '../src/enums';
import * as metaData from '../src/metaData';
import cache from '../src/cache/cache';
import VoxelManager from '../src/utilities/VoxelManager';
import {
  registerImageLoader,
  unregisterAllImageLoaders,
} from '../src/loaders/imageLoader';
import {
  clearLostContext,
  init,
  recordLostContext,
  resetInitialization,
  setRenderBackend,
} from '../src/init';
import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import TiledRenderingEngine from '../src/RenderingEngine/TiledRenderingEngine';
import { getRenderingEngine } from '../src/RenderingEngine/getRenderingEngine';
import renderToCanvasGPU from '../src/utilities/renderToCanvasGPU';
import {
  getGpuMemoryByKind,
  resetGpuMemoryLedger,
} from '../src/utilities/gpuMemoryLedger';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import supportsNorm16LinearCached from '@kitware/vtk.js/Rendering/OpenGL/Texture/supportsNorm16Linear';
import { create2DStandIn, createWebGL2StandIn } from './utils/webglStandIn';

/**
 * With CPU rendering chosen (`rendering.planar.renderBackend: 'cpu'`) on a
 * device with WebGL, a rendering engine makes no WebGL context for the
 * planar viewports that draw on the CPU, as the 5.x engine made none for
 * the stack viewport with `useCPURendering`. A viewport that needs WebGL
 * makes it: a 3D viewport at its mount, a planar viewport when the GPU
 * draws one of its display sets (a switch of the backend, a display set
 * pinned to the GPU, the restore of a lost context), and a caller that
 * asks for the render window of a viewport.
 *
 * The real engines draw with the vtk.js OpenGL classes on a WebGL2 stand-in
 * (`utils/webglStandIn`); every request of a WebGL context on a canvas is
 * counted.
 */

let mockWebGL = true;

jest.mock('../src/utilities/renderingCapabilities', () => {
  const actual = jest.requireActual('../src/utilities/renderingCapabilities');

  return {
    ...actual,
    getRenderingCapabilities: () => ({
      webgl: mockWebGL,
      maxTextureSize: mockWebGL ? 4096 : 0,
      max3DTextureSize: mockWebGL ? 2048 : 0,
      renderer: mockWebGL ? 'WebGL 2.0 stand-in' : '',
      softwareRasterizer: false,
      webglCanvasCopy: mockWebGL,
      norm16: mockWebGL,
      norm16Linear: mockWebGL,
      unorm16: mockWebGL,
      unorm16Linear: mockWebGL,
      float: mockWebGL,
      floatLinear: mockWebGL,
      halfFloat: mockWebGL,
      halfFloatLinear: mockWebGL,
    }),
  };
});

jest.mock(
  '@kitware/vtk.js/Rendering/OpenGL/Texture/supportsNorm16Linear',
  () => ({
    __esModule: true,
    default: jest.fn(() => true),
  })
);

const SIZE = 64;
const COLUMNS = 8;
const ROWS = 6;
const LOADER = 'cpuWebGLContexts';
const WEBGL_TYPES = new Set([
  'webgl',
  'webgl2',
  'experimental-webgl',
  'experimental-webgl2',
]);

/** Every request of a WebGL context, and the canvases that got one. */
let webglRequests;
let webglCanvases;
const engines = [];
const providers = [];
const cachedImageIds = [];

beforeEach(() => {
  mockWebGL = true;
  supportsNorm16LinearCached.mockClear();
  webglRequests = 0;
  webglCanvases = new Set();
  resetGpuMemoryLedger();
  window.devicePixelRatio = 1;
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (type) {
      if (type === '2d') {
        this.standIn2D ||= create2DStandIn(this);

        return this.standIn2D;
      }

      if (!WEBGL_TYPES.has(type)) {
        return null;
      }

      webglRequests++;

      if (!mockWebGL) {
        return null;
      }

      if (!this.standInGL) {
        this.glCalls = {};
        this.standInGL = createWebGL2StandIn(this, this.glCalls);
      }

      webglCanvases.add(this);

      return this.standInGL;
    });
  ['clientWidth', 'clientHeight'].forEach((key) =>
    jest
      .spyOn(HTMLCanvasElement.prototype, key, 'get')
      .mockImplementation(() => SIZE)
  );
});

afterEach(() => {
  engines.splice(0).forEach((engine) => engine.destroy());
  getRenderingEngine('_thumbnails')?.destroy();
  providers.splice(0).forEach((provider) => metaData.removeProvider(provider));
  cachedImageIds.splice(0).forEach((imageId) => {
    if (cache.getImage(imageId)) {
      cache.removeImageLoadObject(imageId);
    }
  });
  unregisterAllImageLoaders();
  displaySetRegistry.clear();
  document.body.innerHTML = '';
  jest.restoreAllMocks();
  resetInitialization();
});

/** Starts as a page whose configuration sets this render backend. */
function initWith(renderBackend) {
  resetInitialization();
  init({ rendering: { planar: { renderBackend } } });
}

/** Waits for the given number of animation frames. */
async function frames(count) {
  for (let frame = 0; frame < count; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

/** Waits for the tasks that wait for an idle period (`whenIdle`). */
async function idleTasks() {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Waits, frame by frame, until `check` holds. */
async function waitFor(check, maxFrames = 60) {
  for (let frame = 0; frame < maxFrames && !check(); frame++) {
    await frames(1);
  }

  expect(check()).toBe(true);
}

/** A grey image of the stack, other values per index. */
function createImage(imageId, index) {
  const scalarData = new Uint16Array(COLUMNS * ROWS).map(
    (_, i) => 10 + ((i * 7 + index * 31) % 50)
  );

  return {
    imageId,
    rows: ROWS,
    columns: COLUMNS,
    width: COLUMNS,
    height: ROWS,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    slope: 1,
    intercept: 0,
    windowCenter: 35,
    windowWidth: 50,
    minPixelValue: 10,
    maxPixelValue: 59,
    color: false,
    rgba: false,
    numberOfComponents: 1,
    invert: false,
    dataType: 'Uint16Array',
    sizeInBytes: scalarData.byteLength,
    getPixelData: () => scalarData,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: COLUMNS,
      height: ROWS,
      scalarData,
      numberOfComponents: 1,
    }),
  };
}

/**
 * A stack of two images of an image loader of the test, with a metadata
 * provider of their image planes, registered as a display set.
 *
 * @returns the images, by image id
 */
function createStack(name) {
  const imageIds = [0, 1].map((index) => `${LOADER}:${name}:${index}`);
  const images = new Map(
    imageIds.map((imageId, index) => [imageId, createImage(imageId, index)])
  );
  const provider = (type, imageId) => {
    const index = imageIds.indexOf(imageId);

    if (index < 0) {
      return;
    }

    if (type === MetadataModules.IMAGE_PLANE) {
      return {
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, index * 2],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        rows: ROWS,
        columns: COLUMNS,
        frameOfReferenceUID: 'cpu-webgl-contexts-frame',
      };
    }

    if (type === MetadataModules.IMAGE_PIXEL) {
      return {
        pixelRepresentation: 0,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        photometricInterpretation: 'MONOCHROME2',
        samplesPerPixel: 1,
      };
    }

    if (type === MetadataModules.GENERAL_SERIES) {
      return { modality: 'CT' };
    }
  };

  metaData.addProvider(provider, 10000);
  providers.push(provider);
  registerImageLoader(LOADER, (imageId) => ({
    promise: Promise.resolve(images.get(imageId)),
  }));
  cachedImageIds.push(...imageIds);
  displaySetRegistry.add(name, { imageIds });

  return images;
}

/** An element of SIZE by SIZE pixels in the document. */
function createElement() {
  const element = document.createElement('div');

  ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight'].forEach(
    (key) => Object.defineProperty(element, key, { value: SIZE })
  );
  element.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: SIZE,
    bottom: SIZE,
    width: SIZE,
    height: SIZE,
  });
  document.body.appendChild(element);

  return element;
}

/** An engine of the given class with planar viewports, and the viewports. */
function createEngineWithPlanarViewports(EngineClass, name, count = 1) {
  const engine = new EngineClass(`${name}-engine`);
  const viewportIds = Array.from(
    { length: count },
    (_, index) => `${name}-planar-${index}`
  );

  engines.push(engine);
  engine.setViewports(
    viewportIds.map((viewportId) => ({
      viewportId,
      type: ViewportType.PLANAR,
      element: createElement(),
      defaultOptions: { orientation: OrientationAxis.ACQUISITION },
    }))
  );

  return {
    engine,
    viewports: viewportIds.map((viewportId) => engine.getViewport(viewportId)),
  };
}

/** Shows the stack of `name` on a planar viewport. */
function showStack(viewport, name, options = {}) {
  return viewport.setDisplaySets({
    displaySetId: name,
    options: { orientation: OrientationAxis.ACQUISITION, ...options },
  });
}

/** The canvas of the first WebGL context of the pool of an engine. */
function poolCanvas(engine) {
  return engine.contextPool
    .getContextByIndex(0)
    .context.getOpenGLRenderWindow()
    .getCanvas();
}

/** The canvas of the offscreen window of a tiled engine. */
function tiledCanvas(engine) {
  return engine.offscreenMultiRenderWindow.getOpenGLRenderWindow().getCanvas();
}

/** The draw of the first layer of the render plan of a planar viewport. */
const drawOf = (viewport) => viewport.getRenderPlan()[0]?.draw;

describe('A rendering engine with CPU rendering chosen on a device with WebGL', () => {
  it('makes no WebGL context, no context pool and no GPU memory for planar viewports that draw on the CPU', async () => {
    initWith('cpu');
    createStack('cpuPool');

    const { engine, viewports } = createEngineWithPlanarViewports(
      ContextPoolRenderingEngine,
      'cpuPool',
      2
    );

    await Promise.all(
      viewports.map((viewport) => showStack(viewport, 'cpuPool'))
    );
    engine.render();
    await frames(3);
    await viewports[0].setImageIdIndex(1);
    engine.resize(true, false);
    await frames(3);
    await idleTasks();

    expect(viewports.map(drawOf)).toEqual(['canvas', 'canvas']);
    expect(webglRequests).toBe(0);
    // The norm16 probe of vtk.js makes a context of its own.
    expect(supportsNorm16LinearCached).not.toHaveBeenCalled();
    expect(engine.contextPool).toBeUndefined();
    expect(getGpuMemoryByKind()).toMatchObject({
      context: 0,
      renderBuffer: 0,
      canvas: 0,
    });
  });

  it('makes no WebGL context and no offscreen window in the tiled engine', async () => {
    initWith('cpu');
    createStack('cpuTiled');

    const { engine, viewports } = createEngineWithPlanarViewports(
      TiledRenderingEngine,
      'cpuTiled',
      2
    );

    await Promise.all(
      viewports.map((viewport) => showStack(viewport, 'cpuTiled'))
    );
    engine.render();
    engine.resize(true, false);
    await frames(3);
    await idleTasks();

    expect(viewports.map(drawOf)).toEqual(['canvas', 'canvas']);
    expect(webglRequests).toBe(0);
    expect(engine.offscreenMultiRenderWindow).toBeUndefined();
  });

  it('makes the WebGL context when a 3D viewport is mounted, and gives the planar viewports none', async () => {
    initWith('cpu');
    createStack('cpu3D');

    const {
      engine,
      viewports: [planar],
    } = createEngineWithPlanarViewports(ContextPoolRenderingEngine, 'cpu3D');

    await showStack(planar, 'cpu3D');
    await frames(2);

    expect(webglRequests).toBe(0);

    engine.enableElement({
      viewportId: 'cpu3D-3d',
      type: ViewportType.VOLUME_3D,
      element: createElement(),
    });
    engine.render();
    await frames(2);

    expect(engine.contextPool.getContextIndexForViewport('cpu3D-3d')).toBe(0);
    expect(webglCanvases.has(poolCanvas(engine))).toBe(true);
    expect(
      engine.contextPool.getContextIndexForViewport(planar.id)
    ).toBeUndefined();
    expect(drawOf(planar)).toBe('canvas');
  });

  it('makes the WebGL context of the tiled engine when a 3D viewport is mounted', async () => {
    initWith('cpu');
    createStack('cpuTiled3D');

    const {
      engine,
      viewports: [planar],
    } = createEngineWithPlanarViewports(TiledRenderingEngine, 'cpuTiled3D');

    await showStack(planar, 'cpuTiled3D');
    await frames(2);

    expect(webglRequests).toBe(0);

    engine.enableElement({
      viewportId: 'cpuTiled3D-3d',
      type: ViewportType.VOLUME_3D,
      element: createElement(),
    });
    engine.render();
    await frames(2);

    expect(webglCanvases.has(tiledCanvas(engine))).toBe(true);
    expect(engine.offscreenMultiRenderWindow.getRenderer(planar.id)).toBe(
      undefined
    );
  });

  it.each([
    ['context pool', ContextPoolRenderingEngine],
    ['tiled', TiledRenderingEngine],
  ])(
    'sets a planar viewport and a 3D viewport in one call of the %s engine, in their order, and gives WebGL to the 3D viewport only',
    (_name, EngineClass) => {
      initWith('cpu');

      const engine = new EngineClass('mixedSet-engine');

      engines.push(engine);
      engine.setViewports([
        {
          viewportId: 'mixedSet-3d',
          type: ViewportType.VOLUME_3D,
          element: createElement(),
        },
        {
          viewportId: 'mixedSet-planar',
          type: ViewportType.PLANAR,
          element: createElement(),
          defaultOptions: { orientation: OrientationAxis.ACQUISITION },
        },
      ]);

      const renderWindow = engine.getOffscreenMultiRenderWindow('mixedSet-3d');

      expect(engine.getViewports().map(({ id }) => id)).toEqual([
        'mixedSet-3d',
        'mixedSet-planar',
      ]);
      expect(renderWindow.getRenderer('mixedSet-3d')).toBe(
        engine.getRenderer('mixedSet-3d')
      );
      expect(renderWindow.getRenderer('mixedSet-planar')).toBeUndefined();
      expect(engine.getRenderer('mixedSet-planar')).toBeDefined();
    }
  );

  it('gives a planar viewport its WebGL context when it is switched to the GPU, with the renderer that it had', async () => {
    initWith('cpu');
    createStack('cpuToGpu');

    const {
      engine,
      viewports: [viewport],
    } = createEngineWithPlanarViewports(ContextPoolRenderingEngine, 'cpuToGpu');

    await showStack(viewport, 'cpuToGpu');
    await frames(2);

    const renderer = viewport.getRenderer();

    expect(drawOf(viewport)).toBe('canvas');
    expect(webglRequests).toBe(0);

    setRenderBackend('gpu');
    await waitFor(() => drawOf(viewport) === 'webgl');
    await waitFor(() => engine.contextPool !== undefined);
    await frames(3);

    const canvas = poolCanvas(engine);

    expect(engine.contextPool.getContextIndexForViewport(viewport.id)).toBe(0);
    expect(webglCanvases.has(canvas)).toBe(true);
    expect(canvas.glCalls.texImage2D?.length).toBeGreaterThan(0);
    expect(viewport.getRenderer()).toBe(renderer);
    expect(engine.getRenderer(viewport.id)).toBe(renderer);
  });

  it('gives a planar viewport of the tiled engine its part of the window when it is switched to the GPU', async () => {
    initWith('cpu');
    createStack('tiledToGpu');

    const {
      engine,
      viewports: [viewport],
    } = createEngineWithPlanarViewports(TiledRenderingEngine, 'tiledToGpu');

    await showStack(viewport, 'tiledToGpu');
    await frames(2);

    const renderer = viewport.getRenderer();

    expect(webglRequests).toBe(0);

    setRenderBackend('gpu');
    await waitFor(() => drawOf(viewport) === 'webgl');
    await waitFor(() => engine.offscreenMultiRenderWindow !== undefined);
    await frames(3);

    const canvas = tiledCanvas(engine);

    expect(engine.offscreenMultiRenderWindow.getRenderer(viewport.id)).toBe(
      renderer
    );
    expect(webglCanvases.has(canvas)).toBe(true);
    expect(canvas.glCalls.texImage2D?.length).toBeGreaterThan(0);
  });

  it('gives a display set pinned to the GPU its WebGL context', async () => {
    initWith('cpu');
    createStack('pinnedGpu');

    const {
      engine,
      viewports: [viewport],
    } = createEngineWithPlanarViewports(
      ContextPoolRenderingEngine,
      'pinnedGpu'
    );

    engine.render();
    await frames(2);

    expect(engine.contextPool).toBeUndefined();
    expect(webglRequests).toBe(0);

    await showStack(viewport, 'pinnedGpu', { renderBackend: 'gpu' });
    await waitFor(() => engine.contextPool !== undefined);
    await frames(3);

    expect(drawOf(viewport)).toBe('webgl');
    expect(engine.contextPool.getContextIndexForViewport(viewport.id)).toBe(0);
    expect(webglCanvases.has(poolCanvas(engine))).toBe(true);
  });

  it('gives a planar viewport its render window when a caller that draws with vtk.js asks for it', () => {
    initWith('cpu');

    const {
      engine,
      viewports: [viewport],
    } = createEngineWithPlanarViewports(
      ContextPoolRenderingEngine,
      'windowAsked'
    );
    const renderer = engine.getRenderer(viewport.id);

    expect(engine.contextPool).toBeUndefined();

    const renderWindow = engine.getOffscreenMultiRenderWindow(viewport.id);

    expect(renderWindow.getRenderer(viewport.id)).toBe(renderer);
    expect(engine.contextPool.getContextIndexForViewport(viewport.id)).toBe(0);
  });

  it('draws a thumbnail on the CPU with no WebGL context', async () => {
    initWith('cpu');

    const images = createStack('thumbnail');
    const [image] = images.values();
    const canvas = document.createElement('canvas');

    canvas.width = SIZE;
    canvas.height = SIZE;
    await renderToCanvasGPU(canvas, image);

    expect(webglRequests).toBe(0);
    expect(
      getRenderingEngine('_thumbnails').offscreenMultiRenderWindow
    ).toBeUndefined();
  });

  it('draws on the CPU on a device without WebGL, with no WebGL context, as before', async () => {
    mockWebGL = false;
    initWith('auto');
    createStack('noWebGL');

    const {
      engine,
      viewports: [viewport],
    } = createEngineWithPlanarViewports(ContextPoolRenderingEngine, 'noWebGL');

    await showStack(viewport, 'noWebGL');
    await frames(2);

    expect(viewport.getUseCustomRenderingPipeline()).toBe(true);
    expect(viewport.getRenderPlan()[0]).toMatchObject({
      draw: 'canvas',
      backend: 'cpu',
      reason: 'noWebGL',
    });
    expect(engine.contextPool).toBeUndefined();
    expect(webglRequests).toBe(0);
  });
});

describe('A planar viewport mounted while its engine falls back from a lost WebGL context', () => {
  it('waits for WebGL on the CPU, and gets its context when the context comes back', async () => {
    initWith('auto');
    createStack('lostContext');

    const engine = new ContextPoolRenderingEngine('lostContext-engine');
    const retry = jest.fn();

    engines.push(engine);
    recordLostContext(engine.id, retry);

    try {
      engine.setViewports([
        {
          viewportId: 'lostContext-planar',
          type: ViewportType.PLANAR,
          element: createElement(),
          defaultOptions: { orientation: OrientationAxis.ACQUISITION },
        },
      ]);

      const viewport = engine.getViewport('lostContext-planar');

      await showStack(viewport, 'lostContext');
      await frames(2);

      expect(viewport.getRenderPlan()[0]).toMatchObject({
        draw: 'canvas',
        reason: 'contextLost',
      });
      expect(
        engine.contextPool.getContextIndexForViewport(viewport.id)
      ).toBeUndefined();

      clearLostContext(engine.id, retry);
      await waitFor(() => drawOf(viewport) === 'webgl');
      await frames(3);

      expect(engine.contextPool.getContextIndexForViewport(viewport.id)).toBe(
        0
      );
      expect(webglCanvases.has(poolCanvas(engine))).toBe(true);
    } finally {
      clearLostContext(engine.id, retry);
    }
  });
});
