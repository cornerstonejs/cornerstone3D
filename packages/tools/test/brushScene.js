import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  RenderingEngine,
  setRenderBackend,
  utilities,
} from '@cornerstonejs/core';
import {
  addTool,
  BrushTool,
  context,
  Enums as ToolEnums,
  init as initTools,
  segmentation,
  ToolGroupManager,
} from '../src';
import { getConfig, setConfig } from '../src/config';
import { draftPixels } from '../src/display/draftProjection';

const { Events, SegmentationRepresentations } = ToolEnums;
export const history = utilities.HistoryMemo.DefaultHistoryMemo;
export const SIZE = 16;
const planes = new Map();
let serial = 0;
let started = false;

/** jsdom has no canvas. The panes draw on the CPU and nothing reads the
 * picture here, so a context that accepts every call is enough. */
function mockCanvas() {
  window.devicePixelRatio = 1;
  window.SVGElement.prototype.getBBox = () => ({ width: 50, height: 20 });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.ImageData ??= class {
    constructor(data, width, height) {
      const blank = typeof data === 'number';
      this.width = blank ? data : width;
      this.height = blank ? width : (height ?? data.length / 4 / width);
      this.data = blank ? new Uint8ClampedArray(data * width * 4) : data;
    }
  };
  HTMLCanvasElement.prototype.getContext = function (kind) {
    if (kind && kind !== '2d') return null;
    const canvas = this;
    return (this.testContext ??= new Proxy(
      {
        getImageData: (_x, _y, w, h) => new ImageData(w, h),
        createImageData: (w, h) => new ImageData(w.width ?? w, w.height ?? h),
        getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
        measureText: () => ({ width: 10 }),
      },
      {
        get: (own, key) =>
          key === 'canvas' ? canvas : (own[key] ?? (() => {})),
      }
    ));
  };
}

function start() {
  if (started) return;
  started = true;
  mockCanvas();
  init({});
  setRenderBackend('cpu');
  initTools();
  addTool(BrushTool);
  metaData.addProvider((type, id) => planes.get(id)?.[type], 30000);
  imageLoader.registerImageLoader('brush', (imageId) => ({
    promise: Promise.resolve().then(() => {
      const scalarData = planes.get(imageId).pixels;
      return {
        imageId,
        rows: SIZE,
        columns: SIZE,
        height: SIZE,
        width: SIZE,
        color: false,
        rgba: false,
        slope: 1,
        intercept: 0,
        windowCenter: 50,
        windowWidth: 100,
        invert: false,
        sizeInBytes: scalarData.byteLength,
        dataType: 'Int16Array',
        numberOfComponents: 1,
        columnPixelSpacing: 1,
        rowPixelSpacing: 1,
        minPixelValue: 0,
        maxPixelValue: 1000,
        getPixelData: () => scalarData,
        getCanvas: () => document.createElement('canvas'),
        voxelManager: utilities.VoxelManager.createImageVoxelManager({
          width: SIZE,
          height: SIZE,
          scalarData,
          numberOfComponents: 1,
        }),
      };
    }),
  }));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One real planar pane with real brushes over a stack of `slices` images.
 * `value(x, y)` gives the pixels that a threshold brush reads. */
export async function openBrushScene({
  slices = 1,
  segments = { 1: {}, 2: {}, 3: {} },
  value = () => 100,
} = {}) {
  start();
  const key = 'brush-scene-' + ++serial;
  const ids = Array.from({ length: slices }, (_, z) => `brush:${key}/${z}`);
  ids.forEach((id, z) =>
    planes.set(id, {
      pixels: Int16Array.from({ length: SIZE * SIZE }, (_, i) =>
        value(i % SIZE, Math.floor(i / SIZE))
      ),
      imagePlaneModule: {
        frameOfReferenceUID: key,
        rows: SIZE,
        columns: SIZE,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, z],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 1,
      },
      imagePixelModule: {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 1,
        photometricInterpretation: 'MONOCHROME2',
      },
      generalSeriesModule: { modality: 'CT', seriesInstanceUID: key },
      voiLutModule: { windowCenter: [50], windowWidth: [100] },
      modalityLutModule: { rescaleSlope: 1, rescaleIntercept: 0 },
    })
  );
  displaySetRegistry.add(key, { imageIds: ids });
  const engine = new RenderingEngine(key);
  const element = document.createElement('div');
  for (const side of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ])
    Object.defineProperty(element, side, { value: 160 });
  element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width: 160,
    height: 160,
    right: 160,
    bottom: 160,
  });
  document.body.appendChild(element);
  engine.enableElement({
    viewportId: key,
    type: Enums.ViewportType.PLANAR,
    element,
  });
  const viewport = engine.getViewport(key);
  await viewport.setDisplaySets({
    displaySetId: key,
    options: { initialImageIdIndex: 0 },
  });
  await Promise.all(ids.map((id) => imageLoader.loadAndCacheImage(id)));
  const maps = imageLoader.createAndCacheDerivedLabelmapImages(ids);
  segmentation.addSegmentations([
    {
      segmentationId: key,
      segments,
      representation: {
        type: SegmentationRepresentations.Labelmap,
        data: {
          imageIds: maps.map((map) => map.imageId),
          referencedImageIds: ids,
        },
      },
    },
  ]);
  context.forViewport(viewport).configure({ activeSegmentationId: key });
  const group = ToolGroupManager.createToolGroup(key);
  const brushes = {
    paint: { activeStrategy: 'FILL_INSIDE_CIRCLE' },
    threshold: {
      activeStrategy: 'THRESHOLD_INSIDE_CIRCLE',
      threshold: { range: [50, 150], isDynamic: false, dynamicRadius: 0 },
    },
    previewPaint: {
      activeStrategy: 'FILL_INSIDE_CIRCLE',
      preview: { enabled: true },
    },
    previewErase: {
      activeStrategy: 'ERASE_INSIDE_CIRCLE',
      preview: { enabled: true },
    },
    previewIsland: {
      activeStrategy: 'THRESHOLD_INSIDE_SPHERE_WITH_ISLAND_REMOVAL',
      threshold: { range: [50, 150], isDynamic: false, dynamicRadius: 0 },
      preview: { enabled: true },
      brushSize: 4,
    },
  };
  for (const [name, configuration] of Object.entries(brushes))
    group.addToolInstance(name, BrushTool.toolName, {
      brushSize: 3,
      ...configuration,
    });
  group.addViewport(key, engine.id);
  history.clear();

  const event = (type, canvas) => {
    const points = {
      page: canvas,
      client: canvas,
      canvas,
      world: viewport.canvasToWorld(canvas),
    };
    return new CustomEvent(type, {
      cancelable: true,
      detail: {
        eventName: type,
        element,
        viewportId: key,
        renderingEngineId: engine.id,
        currentPoints: points,
        startPoints: points,
        lastPoints: points,
        deltaPoints: points,
        event: { timeStamp: 1, preventDefault() {}, stopPropagation() {} },
      },
    });
  };
  /** Draw through pixel positions of the image. */
  function stroke(name, points) {
    for (const other of Object.keys(brushes))
      if (other !== name) group.setToolDisabled(other);
    group.setToolActive(name, { bindings: [{ mouseButton: 1 }] });
    const path = points.map(([x, y]) => viewport.worldToCanvas([x, y, 0]));
    if (
      !group
        .getToolInstance(name)
        .preMouseDownCallback(event(Events.MOUSE_DOWN, path[0]))
    )
      return false;
    for (const point of path.slice(1))
      element.dispatchEvent(event(Events.MOUSE_DRAG, point));
    element.dispatchEvent(event(Events.MOUSE_UP, path.at(-1)));
    return true;
  }

  /** Pixels of every segment on the first image, wherever they are stored. */
  function voxels(view = (pixels) => pixels) {
    const { labelmaps, segmentBindings } =
      segmentation.state.getSegmentation(key).representationData.Labelmap;
    const result = {};
    for (const [index, { labelmapId, labelValue }] of Object.entries(
      segmentBindings
    )) {
      const { imageIds } = labelmaps[labelmapId];
      const pixels = view(cache.getImage(imageIds[0]).voxelManager);
      const own = [];
      for (let i = 0; i < SIZE * SIZE; i++)
        if (pixels.getAtIndex(i) === labelValue) own.push(i);
      if (own.length) result[index] = own;
    }
    return result;
  }
  const count = (state) =>
    Object.fromEntries(
      Object.entries(state).map(([index, own]) => [index, own.length])
    );

  return {
    key,
    viewport,
    stroke,
    voxels,
    shown: () => voxels(draftPixels),
    count,
    /** Wait for the frame that shows the last change. */
    rendered: () => wait(30),
    select: (index) =>
      segmentation.segmentIndex.setActiveSegmentIndex(key, index),
    segment: (index) => segmentation.get(key).segment(index),
    setMode: (overwriteMode) =>
      setConfig({ ...getConfig(), segmentation: { overwriteMode } }),
    close() {
      const { segmentation: _mode, ...config } = getConfig();
      setConfig(config);
      ToolGroupManager.destroyToolGroup(key);
      engine.destroy();
      segmentation.removeAllSegmentations();
      displaySetRegistry.remove?.(key);
      element.remove();
      history.clear();
    },
  };
}
