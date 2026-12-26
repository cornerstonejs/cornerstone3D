/**
 * Series of images whose loads a jest test holds back, releases or fails, on
 * real planar viewports that draw on the CPU: what a viewport shows while an
 * image, a display set or a volume is on its way.
 */
import * as cornerstone3D from '../../src/index';
import { CPU_SLICE_REST_DELAY_MS } from '../../src/RenderingEngine/Viewports/Planar/planarCpuSliceRest';
import { createPlanarViewportOnStandInEngine } from './planarViewportOnStandInEngine';
import { setSize } from './volumeViewport3DOnStandInEngine';

const {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  setRenderBackend,
  utilities,
} = cornerstone3D;

const SCHEME = 'heldSeries';

/** The rows and the columns of an image, of 1 by 1 mm pixels. */
export const SIZE = 32;

/** The distance between two images in mm. */
export const SPACING = 3;

/** The series that are registered now, by name. */
const seriesByName = new Map();
const engines = [];

const nameOf = (imageId) => imageId.split(':')[1];
const sliceOf = (imageId) => Number(imageId.split(':')[2]);

function createImage(imageId) {
  const series = seriesByName.get(nameOf(imageId));
  const { windowCenter, windowWidth } = series.window(sliceOf(imageId));
  const pixels = new Int16Array(SIZE * SIZE).fill(
    series.value(sliceOf(imageId))
  );

  pixels[0] = 500 + sliceOf(imageId);

  return {
    imageId,
    rows: SIZE,
    columns: SIZE,
    width: SIZE,
    height: SIZE,
    slope: 1,
    intercept: 0,
    windowCenter: windowCenter[0],
    windowWidth: windowWidth[0],
    minPixelValue: 10 * sliceOf(imageId),
    maxPixelValue: 500 + sliceOf(imageId),
    numberOfComponents: 1,
    dataType: 'Int16Array',
    color: false,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    sizeInBytes: pixels.byteLength,
    imageFrame: { photometricInterpretation: 'MONOCHROME2' },
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
}

function loadImage(imageId) {
  const { gates, loads, loadTime } = seriesByName.get(nameOf(imageId));
  const slice = sliceOf(imageId);
  const ms = loadTime(slice);

  loads.push(slice);

  return {
    promise: Promise.resolve(
      gates.get(slice)?.promise ??
        (ms && new Promise((resolve) => setTimeout(resolve, ms)))
    ).then(() => createImage(imageId)),
  };
}

function provider(type, imageId) {
  const series = String(imageId).startsWith(`${SCHEME}:`)
    ? seriesByName.get(nameOf(imageId))
    : undefined;

  if (!series) {
    return;
  }

  return {
    imagePlaneModule: {
      frameOfReferenceUID: series.frameOfReferenceUID,
      rows: SIZE,
      columns: SIZE,
      imageOrientationPatient: series.orientation,
      rowCosines: series.orientation.slice(0, 3),
      columnCosines: series.orientation.slice(3),
      imagePositionPatient: series.origin(sliceOf(imageId)),
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: series.thickness,
    },
    imagePixelModule: {
      photometricInterpretation: 'MONOCHROME2',
      samplesPerPixel: 1,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
      rows: SIZE,
      columns: SIZE,
    },
    voiLutModule: series.window(sliceOf(imageId)),
    generalSeriesModule: {
      modality: 'CT',
      seriesInstanceUID: nameOf(imageId),
    },
    instance: series.instance?.(sliceOf(imageId)),
  }[type];
}

/**
 * Registers a series, and a display set of its images under the same name.
 *
 * @param options.position - the place of an image along z in mm
 * @param options.origin - the whole position of an image, in place of `position`
 * @param options.orientation - the orientation of the images, axial by default
 * @param options.thickness - the thickness of the slices in mm
 * @param options.value - the value of the pixels of an image, but the first
 * @param options.instance - more tags of an image, as a time point
 * @param options.window - the window of an image, as its file gives it
 * @param options.loadTime - how long the load of an image takes in ms, by the
 * timers of the test
 */
export function createHeldSeries(
  name,
  {
    slices = 8,
    position = (slice) => SPACING * slice,
    origin = (slice) => [0, 0, position(slice)],
    orientation = [1, 0, 0, 0, 1, 0],
    thickness = SPACING,
    value = (slice) => 10 * slice,
    instance,
    window: windowOf = () => ({ windowCenter: [500], windowWidth: [1000] }),
    loadTime = () => 0,
    frameOfReferenceUID = 'held-series-frame',
  } = {}
) {
  const imageIds = Array.from(
    { length: slices },
    (_, slice) => `${SCHEME}:${name}:${slice}`
  );
  const series = {
    imageIds,
    origin,
    orientation,
    thickness,
    value,
    instance,
    window: windowOf,
    loadTime,
    frameOfReferenceUID,
    /** The slices that were asked of the image loader, in that order. */
    loads: [],
    gates: new Map(),
    /** Lets the next load of these slices wait. */
    hold(...held) {
      for (const slice of held) {
        const gate = {};

        gate.promise = new Promise((resolve, reject) =>
          Object.assign(gate, { resolve, reject })
        );
        gate.promise.catch(() => undefined);
        series.gates.set(slice, gate);
      }
    },
    release(...held) {
      for (const slice of held) {
        series.gates.get(slice).resolve();
        series.gates.delete(slice);
      }
    },
    /** Lets the load of a slice, which waits or comes, fail. */
    fail(slice) {
      if (!series.gates.has(slice)) {
        series.hold(slice);
      }

      series.gates.get(slice).reject(new Error(`no image ${name} ${slice}`));
    },
    /** Lets the next load of a slice that failed succeed. */
    repair(slice) {
      series.gates.delete(slice);
    },
  };

  seriesByName.set(name, series);
  displaySetRegistry.add(name, { imageIds });

  return series;
}

/** Registers the loader and the metadata of the series. */
export function setUpHeldSeries() {
  window.devicePixelRatio = 1;
  init({});
  setRenderBackend('cpu');
  imageLoader.registerImageLoader(SCHEME, loadImage);
  metaData.addProvider(provider, 20000);
}

/** Removes the viewports and the series of a test. */
export function tearDownHeldSeries() {
  engines.splice(0).forEach((engine) => engine.destroy());
  seriesByName.clear();
  setRenderBackend('auto');
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeAllProviders();
  imageLoader.unregisterAllImageLoaders();
  document.body.innerHTML = '';
}

/**
 * Makes a planar viewport of `width` by `height` pixels that draws on the CPU.
 * `tearDownHeldSeries` destroys it.
 */
export function createPlanarViewport(
  viewportId = 'planar',
  { width = 64, height = 64, defaultOptions = {}, ViewportClass } = {}
) {
  const element = document.createElement('div');

  document.body.appendChild(element);
  setSize(element, width, height);

  const { renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
    element,
    viewportId,
    { defaultOptions, ViewportClass }
  );

  engines.push(renderingEngine);

  // The CPU canvas fills its pane by CSS, which jsdom does not lay out.
  const canvas = element.querySelector('canvas');

  canvas.getBoundingClientRect = () => element.getBoundingClientRect();
  Object.defineProperties(canvas, {
    clientWidth: { get: () => element.clientWidth },
    clientHeight: { get: () => element.clientHeight },
  });

  return viewport;
}

/** Gives the pane of a viewport another size, as a rendering engine does. */
export function resizeTo(viewport, width, height) {
  setSize(viewport.element, width, height);
  viewport.resize();
}

/** Short names of the events that say what a viewport shows. */
const EVENT_NAMES = {
  [Enums.Events.NEW_IMAGE]: 'image',
  [Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED]: 'look',
  [Enums.Events.CAMERA_MODIFIED]: 'camera',
  [Enums.Events.CAMERA_RESET]: 'reset',
  [Enums.Events.DISPLAY_SETS_CHANGED]: 'displaySets',
  [Enums.Events.RENDER_PLAN_CHANGED]: 'plan',
  [Enums.Events.IMAGE_RENDERED]: 'drawn',
};

/**
 * Records the events of a viewport in their order, each as a short name with
 * its cause or its display set, and the detail of each.
 */
export function recordEvents(viewport, names = Object.values(EVENT_NAMES)) {
  const record = { order: [], details: [] };

  for (const [type, name] of Object.entries(EVENT_NAMES)) {
    if (!names.includes(name)) {
      continue;
    }

    viewport.element.addEventListener(type, ({ detail }) => {
      record.order.push(
        [name, detail.cause ?? (name === 'plan' ? detail.displaySetId : '')]
          .filter(Boolean)
          .join(' ')
      );
      record.details.push(detail);
    });
  }

  record.clear = () => {
    record.order.length = 0;
    record.details.length = 0;
  };

  return record;
}

/** Lets the pending promise jobs, timers and frames of a few turns run. */
export async function settle(turns = 6) {
  for (let turn = 0; turn < turns; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * Waits until the views that show now are at rest. A view draws once more, on
 * the pixels of the screen, when it has not changed for
 * CPU_SLICE_REST_DELAY_MS. On a machine that stands still for a moment that
 * draw comes during `settle`, so a test that counts draws lets it pass first.
 */
export async function atRest() {
  await new Promise((resolve) => setTimeout(resolve, CPU_SLICE_REST_DELAY_MS));
  await settle();
}

/** Values rounded to a thousandth, with no negative zero. */
export const rounded = (values) =>
  Array.from(values, (value) => Math.round(value * 1000) / 1000 + 0);
