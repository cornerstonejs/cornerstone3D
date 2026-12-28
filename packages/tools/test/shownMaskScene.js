import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  init,
  metaData,
  RenderingEngine,
  setRenderBackend,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { ImageData as CanvasImageData } from 'canvas';
import {
  addTool,
  BrushTool,
  context,
  Enums as ToolEnums,
  init as initTools,
  PaintFillTool,
  RectangleScissorsTool,
  RegionSegmentTool,
  segmentation,
  ToolGroupManager,
  utilities as toolUtilities,
} from '../src';

/**
 * One pane of a 4D or 3D PET, of a CT, or of both, and a mask on the images of
 * the PET. Each mask image has a segment and a colour of its own, so the picture
 * tells which mask image it shows, and a pick tells which one it found. A stroke
 * goes through the real tools, and every voxel of every mask image is compared.
 *
 * What is right is worked out here from the places of the images, with nothing
 * of the library.
 */
const { ACQUISITION, AXIAL } = Enums.OrientationAxis;
const { Events, SegmentationRepresentations } = ToolEnums;
const SCHEME = 'shownMask';
const DYNAMIC = 'cornerstoneStreamingDynamicImageVolume';
const others = [PaintFillTool, RectangleScissorsTool, RegionSegmentTool];
export const history = utilities.HistoryMemo.DefaultHistoryMemo;

/** Rows and columns of an image, of 4 by 4 mm pixels. */
const SIZE = 32;
const PIXEL = 4;
/** The pane in pixels. */
const PANE = 128;
/** The segment that the tools draw. */
const DRAWN = 200;
/** The middle of the label of each mask image, and of the strokes, in mm. */
const LABEL = [34, 34];
const BLANK = [90, 90];

const steps = (count, step, start = 0) =>
  Array.from({ length: count }, (_, k) => +(start + k * step).toFixed(3));

/** The places of the PET images along z, in mm. */
export const PLACES = {
  even: steps(8, 5),
  gap: [0, 5, 10, 25, 30, 35],
  irregular: [0, 5, 15, 20, 35],
  // Each step is almost the mean one, and the differences add up to 3.4 mm.
  drift: [...steps(8, 2.5), ...steps(8, 3.4, 20)],
};
const CT = { drift: steps(15, 3), other: steps(8, 5) };

const series = new Map();

const find = (imageId) => {
  const [scheme, name, index] = String(imageId).split(':');

  return scheme === SCHEME && series.has(name)
    ? { ...series.get(name), index: Number(index) }
    : undefined;
};

function provider(type, imageId) {
  const found = find(imageId);

  if (!found) return;

  const { places, phases, name, index, thickness, shifts } = found;

  return {
    imagePlaneModule: {
      frameOfReferenceUID: 'shown-mask-frame',
      rows: SIZE,
      columns: SIZE,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [shifts?.[index] ?? 0, 0, places[index]],
      pixelSpacing: [PIXEL, PIXEL],
      rowPixelSpacing: PIXEL,
      columnPixelSpacing: PIXEL,
      sliceThickness: thickness,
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
    generalSeriesModule: { modality: 'CT', seriesInstanceUID: name },
    TemporalPositionIdentifier: phases?.[index],
  }[type];
}

function loadImage(imageId) {
  const scalarData = new Int16Array(SIZE * SIZE);

  return {
    promise: Promise.resolve({
      imageId,
      rows: SIZE,
      columns: SIZE,
      width: SIZE,
      height: SIZE,
      slope: 1,
      intercept: 0,
      windowCenter: 500,
      windowWidth: 1000,
      minPixelValue: 0,
      maxPixelValue: 1000,
      numberOfComponents: 1,
      dataType: 'Int16Array',
      color: false,
      rowPixelSpacing: PIXEL,
      columnPixelSpacing: PIXEL,
      sizeInBytes: scalarData.byteLength,
      imageFrame: { photometricInterpretation: 'MONOCHROME2' },
      getPixelData: () => scalarData,
      voxelManager: utilities.VoxelManager.createImageVoxelManager({
        width: SIZE,
        height: SIZE,
        numberOfComponents: 1,
        scalarData,
      }),
    }),
  };
}

let started = false;

function start() {
  if (started) return;

  started = true;
  window.devicePixelRatio = 1;
  window.ImageData = global.ImageData = CanvasImageData;
  // jsdom has no layout. The pane and all that is in it have one size.
  for (const side of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ])
    Object.defineProperty(window.HTMLElement.prototype, side, {
      configurable: true,
      get: () => PANE,
    });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width: PANE,
    height: PANE,
    right: PANE,
    bottom: PANE,
  });
  // Frames without a wait: the table has thousands of steps.
  window.requestAnimationFrame = (draw) =>
    setTimeout(() => draw(performance.now()), 0);
  window.cancelAnimationFrame = clearTimeout;
  URL.createObjectURL ??= () => 'blob:cursor';
  window.SVGElement.prototype.getBBox = () => ({ width: 50, height: 20 });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  init({});
  initTools();
  [BrushTool, ...others].forEach((tool) => addTool(tool));
  imageLoader.registerImageLoader(SCHEME, loadImage);
}

function register(name, { places, phases, thickness, shifts }) {
  const imageIds = places.map((_, index) => `${SCHEME}:${name}:${index}`);

  series.set(name, { name, places, phases, thickness, shifts });

  return imageIds;
}

const frame = () =>
  new Promise((resolve) => window.requestAnimationFrame(resolve));

/** Lets the draws and the promises of a change run. */
async function settle(frames = 3) {
  for (let n = 0; n < frames; n++) {
    await frame();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Which of the images a mask covers. */
export const COVERS = {
  all: () => true,
  'every second slice': ({ slice }) => slice % 2 === 0,
  'two slices': ({ slice, count }) => slice === 1 || slice === count - 2,
  'one slice': ({ slice }) => slice === 2,
  'a run of slices': ({ slice }) => slice >= 2 && slice <= 4,
  'time point 2': ({ time }) => time === 2,
  'time points 2 and 3': ({ time }) => time !== 1,
  'time point 1 and one slice': ({ time, slice }) => time === 1 || slice === 1,
};

const colorOf = (n) => [
  (n % 5) * 60,
  (Math.floor(n / 5) % 5) * 60,
  255 - 60 * Math.floor(n / 25),
];

let serial = 0;

/**
 * @param kind - the places of the PET images, see `PLACES`
 * @param times - how many time points the PET has
 * @param cover - the images with a mask image, see `COVERS`
 * @param over - 'own' (the PET alone), 'ct' (the CT alone) or 'ct+pt'
 * @param pane - 'images' or 'volume'
 * @param tilt - how far the plane of a volume pane is turned, in degrees
 * @param beside - how far the PET lies beside the slices of the CT, in mm
 * @param shift - how far slice 2 of the PET lies beside the others, along its
 * rows and in mm
 * @param storage - 'images', or 'volume' for a labelmap volume that is derived
 * from a volume of the PET, with a slice for each image
 * @param isListed - whether the PET is a registered display set
 * @param isFirstLost - whether the layer names an image that is not there for
 * its first mask image
 */
export async function openShownMaskScene({
  kind = 'even',
  times = 1,
  cover = 'all',
  over = 'own',
  pane = 'images',
  tilt = 0,
  beside = 0,
  shift = 0,
  storage = 'images',
  isListed = true,
  isFirstLost = false,
}) {
  start();
  metaData.addProvider(provider, 30000);
  setRenderBackend('cpu');

  const key = `shown-mask-${++serial}`;
  const [ct, pt] = [`ct${serial}`, `pt${serial}`];
  const list = PLACES[kind];
  const ctPlaces = CT[kind] ?? CT.other;
  const thickness = kind === 'drift' ? 3 : 5;
  const images = Array.from({ length: times }, (_, t) =>
    list.map((place, slice) => ({
      place: place + beside,
      slice,
      count: list.length,
      time: t + 1,
    }))
  ).flat();
  const imageIds = register(pt, {
    places: images.map(({ place }) => place),
    phases: times > 1 ? images.map(({ time }) => time) : undefined,
    thickness,
    shifts: images.map(({ slice }) => (slice === 2 ? shift : 0)),
  });
  const ctIds = register(ct, { places: ctPlaces, thickness: 3 });
  // Without a volume in its display set, a 4D series shows image by image.
  const isStack = over === 'own' && pane === 'images';
  const volumeId =
    times > 1 && !isStack
      ? `${DYNAMIC}:${pt}`
      : shift
        ? `local:${pt}`
        : undefined;

  // Images that are not in line make a volume only when an application asks.
  if (shift)
    volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, imageIds);
  displaySetRegistry.add(ct, { imageIds: ctIds });
  if (isListed)
    displaySetRegistry.add(pt, { imageIds, ...(volumeId && { volumeId }) });

  const engine = new RenderingEngine(key);
  const element = document.createElement('div');

  document.body.appendChild(element);
  engine.enableElement({
    viewportId: key,
    type: Enums.ViewportType.PLANAR,
    element,
  });

  const viewport = engine.getViewport(key);

  const options = { orientation: pane === 'images' ? ACQUISITION : AXIAL };
  const shownSets = { own: [pt], ct: [ct], 'ct+pt': [ct, pt] }[over];

  await viewport.setDisplaySets(
    ...shownSets.map((displaySetId) => ({ displaySetId, options }))
  );
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

  /** The mask images, by the index of their source image. */
  const covered = images.flatMap((image, k) =>
    COVERS[cover](image) ? [k] : []
  );
  const derived =
    storage === 'volume' &&
    volumeLoader.createAndCacheDerivedLabelmapVolume(
      volumeLoader.createAndCacheVolumeFromImagesSync(`local:${pt}`, imageIds)
        .volumeId,
      { volumeId: `local:mask-${pt}` }
    );
  const masks = derived
    ? derived.imageIds.map((id) => cache.getImage(id))
    : imageLoader.createAndCacheDerivedLabelmapImages(
        covered.map((k) => imageIds[k])
      );

  masks.forEach((mask, m) => paintLabel(mask, m));

  segmentation.addSegmentations([
    {
      segmentationId: key,
      segments: Object.fromEntries([
        ...images.map((_, m) => [m + 1, { color: colorOf(m) }]),
        [DRAWN, { color: [255, 255, 255] }],
      ]),
      representation: {
        type: SegmentationRepresentations.Labelmap,
        data: derived
          ? { volumeId: derived.volumeId }
          : {
              imageIds: masks.map(({ imageId }) => imageId),
              referencedImageIds: covered.map((k, m) =>
                isFirstLost && m === 0 ? `${SCHEME}:lost:0` : imageIds[k]
              ),
            },
      },
    },
  ]);

  const display = context.forViewport(viewport);

  segmentation
    .get(key)
    .display.forViewport(viewport)
    .setRepresentation('Labelmap');
  display.configure({ activeSegmentationId: key });
  display.setDefaultStyle('Labelmap', {
    renderFill: true,
    renderOutline: false,
    fillAlpha: 1,
    smoothEdges: false,
  });
  segmentation.segmentIndex.setActiveSegmentIndex(key, DRAWN);

  const group = ToolGroupManager.createToolGroup(key);
  const brushes = {
    circle: { activeStrategy: 'FILL_INSIDE_CIRCLE', brushSize: 9 },
    erase: { activeStrategy: 'ERASE_INSIDE_CIRCLE', brushSize: 9 },
    sphere: { activeStrategy: 'FILL_INSIDE_SPHERE', brushSize: 9 },
    threshold: {
      activeStrategy: 'THRESHOLD_INSIDE_CIRCLE',
      brushSize: 9,
      threshold: { range: [-100, 100], isDynamic: false, dynamicRadius: 0 },
    },
  };

  for (const [name, configuration] of Object.entries(brushes))
    group.addToolInstance(name, BrushTool.toolName, configuration);
  others.forEach(({ toolName }) => group.addTool(toolName));
  group.addViewport(key, engine.id);
  history.clear();

  const refused = [];
  const onRefused = ({ detail }) => refused.push(detail.reason);

  eventTarget.addEventListener(Events.CHANGE_REFUSED, onRefused);
  await settle();

  const radians = (tilt * Math.PI) / 180;
  const turned = tilt && {
    viewPlaneNormal: [0, -Math.sin(radians), -Math.cos(radians)],
    viewUp: [0, -Math.cos(radians), Math.sin(radians)],
  };
  let at = { time: 1, z: 0, image: undefined };

  /** Several mask images at one place belong to the time point of each. */
  const isForAllTimes =
    new Set(covered.map((k) => images[k].slice)).size === covered.length;
  const [first, last] = [list[0] + beside, list.at(-1) + beside];
  const mean = (last - first) / (list.length - 1);

  /** The slice of the PET that a pane shows at a depth, or undefined. */
  function sliceAt(z) {
    if (over === 'own' && pane === 'images') return at.image.slice;

    const k = (z - first) / mean;
    // A pane of the reconstruction shows evenly spaced slices. So does a layer
    // of images that all lie near such a place.
    const drift = Math.max(...list.map((p, i) => Math.abs(p - i * mean)));

    if (over === 'own' || (kind === 'even' && drift < 1e-6)) {
      const nearest = Math.round(k + 1e-9);

      return nearest >= 0 && nearest < list.length ? nearest : undefined;
    }

    // Any other layer shows the image that lies there, within half a slice.
    const gaps = list.map((place, i) => [
      i ? place - list[i - 1] : Infinity,
      i < list.length - 1 ? list[i + 1] - place : Infinity,
    ]);
    const sorted = list
      .slice(1)
      .map((place, i) => place - list[i])
      .sort((a, b) => a - b);
    const usual = sorted[Math.floor((sorted.length - 1) / 2)];
    const reaches = gaps.map((around) => {
      const joined = around.filter((gap) => gap <= 1.2 * usual);

      return (
        Math.max(
          ...joined,
          0,
          Math.min(...around, Math.max(usual, thickness))
        ) / 2
      );
    });
    const near = list
      .map((place, i) => ({ i, distance: Math.abs(place + beside - z) }))
      .filter(({ i, distance }) => distance <= reaches[i] + 0.05)
      .sort((a, b) => a.distance - b.distance);

    return near[0]?.i;
  }

  /** The mask image that belongs to the pane, or null. */
  function truth() {
    const slice = sliceAt(at.z);
    const m = covered.findIndex(
      (k) =>
        images[k].slice === slice &&
        (isForAllTimes || images[k].time === at.time)
    );

    return m === -1 ? null : m;
  }

  /** Goes to a slice of the pane and a time point. `isShared` moves the time
   * point of the series, which each pane without one of its own follows. */
  async function goTo(index, time = 1, { isShared = false, frames = 4 } = {}) {
    const dynamic = volumeId && cache.getVolume(volumeId);

    if (isShared && dynamic) dynamic.dimensionGroupNumber = time;

    const own = !isShared && times > 1 && { dimensionGroupNumber: time };

    if (viewport.getCurrentMode() === 'stack') {
      if (own) viewport.setViewState(own);

      const imageIndex =
        over === 'own'
          ? images.findIndex((im) => im.slice === index && im.time === time)
          : index;

      at = {
        time,
        image: over === 'own' ? images[imageIndex] : undefined,
        z: over === 'own' ? images[imageIndex].place : ctPlaces[index],
      };
      await viewport.setImageIdIndex(imageIndex);
    } else {
      at = {
        time,
        z: over === 'own' ? first + index * mean : ctPlaces[index],
      };
      viewport.setViewState({
        ...own,
        slice: {
          kind: 'volumePoint',
          sliceWorldPoint: [SIZE * 2, SIZE * 2, at.z],
        },
        ...(turned && { orientation: turned }),
      });
    }
    await settle(frames);
  }

  /** Goes to any plane of a volume pane, in mm along the slices. */
  async function goToPlane(z, { time = 1, orientation, frames = 4 } = {}) {
    at = { time, z };
    viewport.setViewState({
      ...(times > 1 && { dimensionGroupNumber: time }),
      ...(orientation && { orientation }),
      slice: { kind: 'volumePoint', sliceWorldPoint: [62, 62, z] },
    });
    await settle(frames);
  }

  /** A point of the pane under a point of the patient, on its plane. */
  const onPlane = ([x, y]) =>
    viewport.canvasToWorld(viewport.worldToCanvas([x, y, at.z]));

  /** The colour of the pane over a point of the patient. */
  function pixelAt(world) {
    const [x, y] = viewport.worldToCanvas(world);
    // The CPU draws on a canvas of its own, over the one of WebGL.
    const [canvas] = [...element.querySelectorAll('canvas')].reverse();

    return Array.from(
      canvas.getContext('2d').getImageData(Math.floor(x), Math.floor(y), 1, 1)
        .data
    ).slice(0, 3);
  }

  function nameOfColor(rgb) {
    if (Math.max(...rgb) < 25) return null;
    if (Math.min(...rgb) > 250) return 'drawn';

    const m = covered.findIndex((_, n) =>
      colorOf(n).every((value, i) => Math.abs(value - rgb[i]) < 8)
    );

    return m === -1 ? `unknown ${rgb}` : m;
  }

  /** The mask image on the screen, or null. */
  const shown = () => nameOfColor(pixelAt([...LABEL, at.z]));
  /** Whether the last stroke is on the screen. */
  const showsStroke = () => nameOfColor(pixelAt([...BLANK, at.z])) === 'drawn';

  const pickAt = (point) =>
    toolUtilities.segmentation.getSegmentIndexAtWorldPoint(
      key,
      onPlane(point),
      { viewport }
    );
  /** The mask image that the pointer finds, or null. */
  const picked = () => {
    const segment = pickAt(LABEL);

    return segment ? segment - 1 : null;
  };

  /** Every voxel of every mask image. */
  const read = () =>
    masks.map(({ imageId }) =>
      Uint8Array.from(cache.getImage(imageId).voxelManager.getScalarData())
    );
  const differing = (a, b) =>
    a.flatMap((values, m) =>
      values.some((value, i) => value !== b[m][i]) ? [m] : []
    );

  const event = (type, point) => {
    const points = {
      page: point,
      client: point,
      canvas: point,
      world: viewport.canvasToWorld(point),
    };

    return new CustomEvent(type, {
      cancelable: true,
      detail: {
        eventName: type,
        element,
        viewportId: key,
        renderingEngineId: engine.id,
        currentPoints: points,
        currentPointsList: [points],
        startPoints: points,
        lastPoints: points,
        deltaPoints: points,
        event: { timeStamp: 1, preventDefault() {}, stopPropagation() {} },
      },
    });
  };

  function activate(name) {
    for (const other of [
      ...Object.keys(brushes),
      ...others.map(({ toolName }) => toolName),
    ])
      if (other !== name) group.setToolDisabled(other);
    group.setToolActive(name, { bindings: [{ mouseButton: 1 }] });
  }

  /** Presses on a point. The result goes on with the drag. */
  function press(name, point = BLANK) {
    const [x, y] = viewport.worldToCanvas([...point, at.z]);

    activate(name);

    const isDown = group
      .getToolInstance(name)
      .preMouseDownCallback(event(Events.MOUSE_DOWN, [x - 5, y - 5]));

    return {
      isDown,
      move: (dx = 5, dy = 5) =>
        element.dispatchEvent(event(Events.MOUSE_DRAG, [x + dx, y + dy])),
      release: (dx = 5, dy = 5) =>
        element.dispatchEvent(event(Events.MOUSE_UP, [x + dx, y + dy])),
    };
  }

  /** The mask images that a stroke of a tool changes, and what it was refused
   * for. */
  function stroke(name = 'circle', point = BLANK) {
    const before = read();

    refused.length = 0;

    const drag = press(name, point);

    if (drag.isDown && name !== PaintFillTool.toolName) {
      drag.move();
      drag.release();
    }

    return { written: differing(before, read()), refused: [...refused] };
  }

  const nameOf = (m) =>
    typeof m === 'number'
      ? `the mask of ${images[covered[m]].place} mm${times > 1 ? `, time ${images[covered[m]].time}` : ''}`
      : m === null
        ? 'none'
        : String(m);

  return {
    key,
    viewport,
    images,
    imageIds,
    covered,
    masks,
    list,
    ctPlaces,
    volumeId,
    at: () => at,
    places: () => (over === 'own' ? list : ctPlaces),
    goTo,
    goToPlane,
    settle,
    truth,
    hasMaskAt: (time) =>
      isForAllTimes || covered.some((k) => images[k].time === time),
    pixelAt,
    nameOfColor,
    shown,
    picked,
    pickAt,
    showsStroke,
    read,
    differing,
    press,
    stroke,
    refused,
    toolOf: (name) => group.getToolInstance(name),
    nameOf,
    LABEL,
    BLANK,
    close() {
      eventTarget.removeEventListener(Events.CHANGE_REFUSED, onRefused);
      ToolGroupManager.destroyToolGroup(key);
      engine.destroy();
      segmentation.removeAllSegmentations();
      displaySetRegistry.clear();
      element.remove();
      history.clear();
      series.clear();
      cache.purgeCache();
      metaData.removeProvider(provider);
      setRenderBackend('auto');
    },
  };
}

/** A label of 5 by 5 pixels that names the mask image. */
export function paintLabel({ voxelManager }, m, point = LABEL) {
  const [x0, y0] = point.map((mm) => Math.round(mm / PIXEL));

  for (let y = y0 - 2; y <= y0 + 2; y++)
    for (let x = x0 - 2; x <= x0 + 2; x++)
      voxelManager.setAtIJK(x, y, 0, m + 1);
}
