import { getConfiguration } from '../../src/init';
import { displaySetRegistry } from '@cornerstonejs/metadata';

export const WIDTH = 400;
export const HEIGHT = 300;
export const SPACING = 0.25;
export const COLUMNS = 40000;
export const ROWS = 30000;
export const ORIGIN = [10, 20, 0];
export const FRAME_OF_REFERENCE_UID = '1.2.3';
export const IMAGE_ID = 'wadors:https://server/studies/1/series/2/instances/3';
/**
 * The resolutions of the levels of the map: level 0 is the coarsest. A real map
 * of this slide has its level 0 at a resolution of 156.25; the tests count from
 * 32, so the fit of the slide, a resolution of 100, is at a level below 0.
 */
const LEVEL_0_RESOLUTION = 32;

const clamp = (value, low, high) =>
  low > high ? (low + high) / 2 : Math.min(Math.max(value, low), high);

/**
 * A stand-in for the OpenLayers view that the microscopy viewer makes. It
 * starts at the rotation of the slide, as the viewer gives it, and does what
 * OpenLayers does with what it is given:
 *
 * - the zoom level and the resolution are tied;
 * - the resolution stops at `setMinZoom` and `setMaxZoom`, and the centre is
 *   not corrected for that. There are whole levels between the two, so the
 *   finest resolution is the one of the last whole level;
 * - a change draws a frame of the map;
 * - with `withinSlide`, as in a real map, the resolution stops at the one that
 *   shows the whole slide, the centre stops where the canvas would show more
 *   than the slide, and a slide smaller than the canvas is centred. The map
 *   remembers what it was given past these limits. It is off
 *   for the tests of the arithmetic of the zoom and the pan, which ask for
 *   views that a real map does not take.
 *
 * It has no animations and no interactions: the wheel zoom of the viewer takes
 * several frames, and its pinch goes past the limits and comes back. The tests
 * in `tests/vitest-browser/slideGestures.browser.test.ts` have the real map.
 */
export function createView(
  slideRotation = 0,
  { withinSlide = false, columns = COLUMNS, rows = ROWS } = {}
) {
  const extent = [0, -rows, columns, 0];
  const state = {
    center: [1000, -2000],
    resolution: 4,
    rotation: slideRotation,
  };
  const limits = { finest: 0, coarsest: Infinity };
  const target = { ...state };
  let size = [WIDTH, HEIGHT];
  let changed = () => {};

  /** The size of the canvas along the axes of the slide. */
  const turnedSize = (rotation) => {
    const cos = Math.abs(Math.cos(rotation));
    const sin = Math.abs(Math.sin(rotation));

    return [size[0] * cos + size[1] * sin, size[0] * sin + size[1] * cos];
  };
  const constrain = (resolution, rotation = target.rotation) => {
    const [width, height] = turnedSize(rotation);
    const whole = withinSlide
      ? Math.max(columns / width, rows / height)
      : Infinity;

    // A slide with few pixels fills the canvas at a resolution under the finest.
    return Math.min(
      Math.max(resolution, limits.finest),
      whole,
      limits.coarsest
    );
  };
  const constrainCenter = (center, resolution = state.resolution) => {
    const [width, height] = turnedSize(target.rotation).map(
      (length) => (length * resolution) / 2
    );

    return withinSlide
      ? [
          clamp(center[0], extent[0] + width, extent[2] - width),
          clamp(center[1], extent[1] + height, extent[3] - height),
        ]
      : [...center];
  };
  const apply = () => {
    const before = JSON.stringify(state);
    const resolution = constrain(target.resolution);

    Object.assign(state, {
      resolution,
      rotation: target.rotation,
      center: constrainCenter(target.center, resolution),
    });

    if (JSON.stringify(state) !== before) {
      changed();
    }
  };
  const set = (part) => {
    Object.assign(target, part);
    apply();
  };
  const resolutionOf = (zoom) => LEVEL_0_RESOLUTION / Math.pow(2, zoom);
  const zoomOf = (resolution) => Math.log2(LEVEL_0_RESOLUTION / resolution);
  const levels = {};
  const limitLevels = (part) => {
    const { least, most } = Object.assign(levels, part);

    if (least !== undefined) {
      limits.coarsest = resolutionOf(least);
    }
    if (most !== undefined) {
      limits.finest = resolutionOf(
        (least ?? 0) + Math.floor(most - (least ?? 0))
      );
    }
    apply();
  };

  return {
    getCenter: () => [...state.center],
    setCenter: (center) => set({ center: [center[0], center[1]] }),
    getResolution: () => state.resolution,
    setResolution: (resolution) => set({ resolution }),
    ...(withinSlide && {
      getConstrainedResolution: (resolution) => constrain(resolution),
      getConstrainedCenter: (center) => constrainCenter(center),
    }),
    getMinResolution: () => limits.finest,
    getMaxResolution: () => limits.coarsest,
    setMaxZoom: (zoom) => limitLevels({ most: zoom }),
    setMinZoom: (zoom) => limitLevels({ least: zoom }),
    getResolutionForZoom: resolutionOf,
    getZoomForResolution: zoomOf,
    getZoom: () => zoomOf(state.resolution),
    setZoom: (zoom) => set({ resolution: resolutionOf(zoom) }),
    getRotation: () => state.rotation,
    setRotation: (rotation) => set({ rotation }),
    getProjection: () => ({ getExtent: () => [...extent] }),
    /**
     * Called by the map: OpenLayers applies the limits of the new size to what
     * it was asked for, and what it shows then is what it was asked for.
     */
    setViewportSize: (next) => {
      size = [...next];
      apply();
      Object.assign(target, state);
    },
    onChange: (listener) => {
      changed = listener;
    },
  };
}

/**
 * The DICOMweb metadata of the slide: one volume image with the pixel
 * spacing, the origin and the frame of reference of the constants above.
 */
function createSlideMetadata(columns, rows) {
  return {
    NumberOfFrames: 1,
    TotalPixelMatrixColumns: columns,
    TotalPixelMatrixRows: rows,
    ImageOrientationSlide: [1, 0, 0, 0, 1, 0],
    ImagedVolumeWidth: columns * SPACING,
    ImagedVolumeHeight: rows * SPACING,
    ImagedVolumeDepth: 1,
    TotalPixelMatrixOriginSequence: [
      {
        XOffsetInSlideCoordinateSystem: ORIGIN[0],
        YOffsetInSlideCoordinateSystem: ORIGIN[1],
        ZOffsetInSlideCoordinateSystem: ORIGIN[2],
      },
    ],
    '00080008': { Value: ['ORIGINAL', 'PRIMARY', 'VOLUME', 'NONE'] },
    '00200052': { Value: [FRAME_OF_REFERENCE_UID] },
  };
}

/** A stand-in for the DICOMweb client that gives the slide metadata. */
export function createClient(columns = COLUMNS, rows = ROWS) {
  return { getDICOMwebMetadata: () => createSlideMetadata(columns, rows) };
}

/**
 * A stand-in for the OpenLayers map that the microscopy viewer makes. It
 * keeps the listeners of its events; `dispatch` calls them, as OpenLayers
 * does after a frame (`postrender`) and once the tiles of the view are
 * drawn (`rendercomplete`). A change of its view, also one that the viewport
 * did not make, draws one frame, in the next animation frame. A listener that
 * gives false keeps an event from the interactions of the map: `dispatch` then
 * gives false. `updateSize` reads the size of the element that the viewer
 * renders in.
 */
export function createMap(view) {
  const mapViewport = document.createElement('div');
  const listeners = new Map();
  let size = [WIDTH, HEIGHT];
  let element;
  let frame;

  view.onChange(() => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      (listeners.get('postrender') ?? []).forEach((handler) => handler());
    });
  });

  return {
    setTarget: (target) => {
      element = target;
    },
    getSize: () => [...size],
    getView: () => view,
    getViewport: () => mapViewport,
    on(eventName, handler) {
      listeners.set(eventName, [...(listeners.get(eventName) ?? []), handler]);
    },
    un(eventName, handler) {
      listeners.set(
        eventName,
        (listeners.get(eventName) ?? []).filter((other) => other !== handler)
      );
    },
    dispatch(eventName, event) {
      return (listeners.get(eventName) ?? []).every(
        (handler) => handler(event) !== false
      );
    },
    render() {},
    updateSize() {
      const pane = element?.closest('[data-viewport-uid]');

      if (pane) {
        size = [pane.clientWidth, pane.clientHeight];
        view.setViewportSize(size);
      }
    },
  };
}

/**
 * A stand-in for the dicom-microscopy-viewer module. Its viewer makes a map
 * whose view starts at the rotation of the slide, pushes the view into
 * `views` and the map into `maps`.
 */
export function createMicroscopyViewerModule(
  slideRotation,
  views,
  maps = [],
  viewOptions = {}
) {
  class VolumeImageViewer {
    constructor() {
      const view = createView(slideRotation, viewOptions);

      views.push(view);
      this.map = createMap(view);
      maps.push(this.map);
    }

    render({ container }) {
      this.map.setTarget(container);
    }

    deactivateDragPanInteraction() {}

    getMap() {
      return this.map;
    }

    getAffine() {
      return undefined;
    }

    cleanup() {}
  }

  class VLWholeSlideMicroscopyImage {
    constructor({ metadata }) {
      Object.assign(this, metadata, {
        ImageType: metadata['00080008'].Value,
      });
    }
  }

  return {
    viewer: { VolumeImageViewer },
    metadata: { VLWholeSlideMicroscopyImage },
    utils: {
      applyTransform: ({ coordinate }) => coordinate,
      applyInverseTransform: ({ coordinate }) => coordinate,
    },
  };
}

/** Makes an element of the test size, with a canvas of the same size. */
function createElement() {
  const element = document.createElement('div');
  const viewportElement = document.createElement('div');
  const canvas = document.createElement('canvas');

  Object.defineProperty(element, 'clientWidth', {
    value: WIDTH,
    writable: true,
  });
  Object.defineProperty(element, 'clientHeight', {
    value: HEIGHT,
    writable: true,
  });
  Object.defineProperty(canvas, 'clientWidth', {
    value: WIDTH,
    writable: true,
  });
  Object.defineProperty(canvas, 'clientHeight', {
    value: HEIGHT,
    writable: true,
  });
  viewportElement.appendChild(canvas);
  element.appendChild(viewportElement);
  document.body.appendChild(element);

  return { element, canvas };
}

/**
 * Runs `mountFn` with the stand-in microscopy viewer as the peer import of
 * dicom-microscopy-viewer. The maps that the viewer makes go into `maps`.
 */
export async function withMicroscopyViewer(
  slideRotation,
  mountFn,
  maps = [],
  viewOptions = {}
) {
  const views = [];
  const configuration = getConfiguration();
  const peerImport = configuration.peerImport;

  configuration.peerImport = async (moduleId) =>
    moduleId === 'dicom-microscopy-viewer'
      ? createMicroscopyViewerModule(slideRotation, views, maps, viewOptions)
      : peerImport(moduleId);

  try {
    await mountFn();
  } finally {
    configuration.peerImport = peerImport;
  }

  return views[views.length - 1];
}

/**
 * Mounts the slide on a next WSI viewport class (the direct class or the
 * adapter) through the default data provider and the real microscopy render
 * path, as an application does. Without a web client the data has none, and
 * without a canvas the viewport gets only the element. The slide has the given
 * `size`, in columns and rows. Gives the viewport,
 * its element, and the view and the map of the slide.
 */
export async function mountNext(
  ViewportClass,
  slideRotation = 0,
  {
    withWebClient = true,
    withCanvas = true,
    withinSlide = false,
    size: [columns, rows] = [COLUMNS, ROWS],
    defaultOptions,
  } = {}
) {
  const { element, canvas } = createElement();
  const viewport = new ViewportClass({
    id: 'wsiNext',
    element,
    canvas: withCanvas ? canvas : undefined,
    renderingEngineId: 'renderingEngine',
    defaultOptions,
  });

  displaySetRegistry.add(IMAGE_ID, {
    imageIds: [IMAGE_ID],
    options: {
      miniNavigationOverlay: false,
      webClient: withWebClient ? createClient(columns, rows) : undefined,
    },
  });

  const maps = [];
  const view = await withMicroscopyViewer(
    slideRotation,
    () => viewport.setDisplaySets({ displaySetId: IMAGE_ID }),
    maps,
    { withinSlide, columns, rows }
  );

  return { viewport, element, view, map: maps[maps.length - 1] };
}

/**
 * Mounts the slide again on a next WSI viewport that shows it, and returns
 * the view of the new map.
 */
export function remountNext(viewport, slideRotation = 0) {
  return withMicroscopyViewer(slideRotation, () =>
    viewport.setDisplaySets({ displaySetId: IMAGE_ID })
  );
}

/** Removes a mounted viewport and its element. */
export function unmount({ viewport, element }) {
  viewport.destroy?.();
  element.remove();
}
