import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import cache from '../src/cache/cache';
import {
  BlendModes,
  Events,
  ImageQualityStatus,
  OrientationAxis,
  ViewportType,
} from '../src/enums';
import { init, resetInitialization } from '../src/init';
import {
  loadAndCacheImage,
  registerImageLoader,
  unregisterAllImageLoaders,
} from '../src/loaders/imageLoader';
import { cornerstoneStreamingDynamicImageVolumeLoader } from '../src/loaders/cornerstoneStreamingDynamicImageVolumeLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import * as metaData from '../src/metaData';
import { defaultVolumeStrategyProvider } from '../src/RenderingEngine/helpers/volumeRenderStrategy';
import RenderingEngine from '../src/RenderingEngine/RenderingEngine';
import { getViewportVolume } from '../src/utilities/getViewportDimensionGroup';
import { announceSliceEdit } from '../src/utilities/sliceEditBridge';
import VoxelManager from '../src/utilities/VoxelManager';
import {
  createTextureMemory,
  readTexels,
  takeUploads,
} from './utils/textureMemory';
import { create2DStandIn } from './utils/webglStandIn';

// What a pane draws a 4D volume from when it uses a 3D texture, as a slab does.
// After each step the texture holds the voxels of the phase on display. The
// texture gets the slices that changed only, so a change that reaches no texture
// would stay on the screen as old data.
//
// The engine, the panes, the mappers, the volume, the cache and the request pool
// are the real ones. The WebGL context is a stand-in that keeps what its 3D
// textures hold, and the image loader answers a request when the test says so.

jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRenderingCapabilities: () => ({
    webgl: true,
    maxTextureSize: 4096,
    max3DTextureSize: 2048,
    renderer: 'WebGL 2.0 stand-in',
    softwareRasterizer: false,
    webglCanvasCopy: true,
    norm16: true,
    norm16Linear: true,
    float: true,
    floatLinear: true,
    halfFloat: true,
    halfFloatLinear: true,
  }),
}));

const SIZE = 4;
const VOXELS = SIZE * SIZE;
const PANE_SIZE = 64;
const OBJECT = 'nm:object?frame=1';
const VOLUME_ID = 'dynamic:nm';
const FULL = [0, 1, 2, 3];

/** The phase, from 1, and the slice of each frame of the series. */
let places;
let requests;
let engines;
/** What each pane drew its last picture from, by slice. */
let drawn;
const texelsOf = (pane) => drawn.get(pane);
/** The animation frames that were asked for and have not run. */
const pendingFrames = new Set();

const placeOf = (imageId) => places[Number(/frame=(\d+)/.exec(imageId)[1]) - 1];
/** Every voxel of the series has a value of its own. */
const valuesOf = ({ phase, slice }) =>
  Array.from({ length: VOXELS }, (_, i) => 1000 * phase + 100 * slice + i);

const provider = (type, imageId) => {
  if (!String(imageId).startsWith('nm:object')) {
    return;
  }

  return {
    instance: {
      NumberOfFrames: places.length,
      TimeSlotVector: places.map(({ phase }) => phase),
      SliceVector: places.map(({ slice }) => slice),
    },
    imagePixelModule: {
      photometricInterpretation: 'MONOCHROME2',
      rows: SIZE,
      columns: SIZE,
      samplesPerPixel: 1,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
    },
    generalSeriesModule: { modality: 'NM', seriesInstanceUID: 'nm' },
    imagePlaneModule: {
      frameOfReferenceUID: 'frame',
      rows: SIZE,
      columns: SIZE,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, placeOf(imageId).slice],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: 1,
    },
  }[type];
};

function makeImage(
  imageId,
  {
    values = valuesOf(placeOf(imageId)),
    quality = ImageQualityStatus.FULL_RESOLUTION,
    size = SIZE,
    ArrayType = Int16Array,
  } = {}
) {
  const pixels = ArrayType.from(values);

  return {
    imageId,
    imageQualityStatus: quality,
    width: size,
    height: size,
    rows: size,
    columns: size,
    numberOfComponents: 1,
    dataType: ArrayType.name,
    minPixelValue: Math.min(...pixels),
    maxPixelValue: Math.max(...pixels),
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: size,
      height: size,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
}

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Lets the loads, the events and the frames that they ask for run. */
async function settle() {
  for (let quiet = 0; quiet < 3; quiet = pendingFrames.size ? 0 : quiet + 1) {
    await wait();
  }
}

const getVolume = () => cache.getVolume(VOLUME_ID);
const idsOf = (phase, slices) =>
  getVolume()
    .getDimensionGroupImageIds(phase)
    .filter((id) => !slices || slices.includes(placeOf(id).slice));

/** Answers the waiting request of an image, before any pane draws. */
function arrive(imageId, { error, ...image } = {}) {
  const request = requests.get(imageId);

  requests.delete(imageId);
  if (error) {
    request?.reject(new Error(error));
  } else {
    request?.resolve(makeImage(imageId, image));
  }
}

/** Answers the waiting requests of these images, one by one in this order. */
async function answer(imageIds = [...requests.keys()], result) {
  await settle();
  for (const imageId of imageIds) {
    arrive(imageId, result);
    await settle();
  }
}

/** Caches a series whose phases have these slices. */
async function createSeries(phases = [FULL, FULL, FULL]) {
  places = phases.flatMap((slices, i) =>
    slices.map((slice) => ({ phase: i + 1, slice }))
  );

  const volume = await volumeLoader.createAndCacheVolume(VOLUME_ID, {
    imageIds: [OBJECT],
  });

  displaySetRegistry.add('nm', {
    imageIds: volume.imageIds,
    volumeId: VOLUME_ID,
  });

  return volume;
}

/** Opens a pane that draws the series from a 3D texture, across its slices. */
async function openPane(
  viewportId,
  {
    phase,
    engineId = 'left',
    orientation = OrientationAxis.SAGITTAL,
    type = ViewportType.PLANAR,
  } = {}
) {
  const engine =
    engines.get(engineId) ??
    engines.set(engineId, new RenderingEngine(engineId)).get(engineId);
  const element = document.createElement('div');

  ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight'].forEach(
    (key) => Object.defineProperty(element, key, { value: PANE_SIZE })
  );
  element.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: PANE_SIZE,
    bottom: PANE_SIZE,
    width: PANE_SIZE,
    height: PANE_SIZE,
  });
  document.body.appendChild(element);
  engine.enableElement({ viewportId, type, element });

  const pane = engine.getViewport(viewportId);

  element.addEventListener(Events.IMAGE_RENDERED, () =>
    drawn.set(pane, readTexels(pane))
  );
  await pane.setDisplaySets({
    displaySetId: 'nm',
    options:
      type === ViewportType.PLANAR
        ? { renderBackend: 'gpu', textureMode: '3d', orientation }
        : {},
  });
  if (phase) {
    pane.setViewState({ dimensionGroupNumber: phase });
  }
  await settle();

  return pane;
}

/** Opens the series, loaded, in a pane. */
async function openLoadedPane(options, phases) {
  await createSeries(phases);

  const pane = await openPane('pane', options);

  await answer();
  await expectVoxels(pane);

  return pane;
}

/** The voxels of the phase that a pane shows, by slice, and 0 for a slice without. */
function voxelsOf(pane) {
  const { voxelManager, dimensions } = getViewportVolume(pane, getVolume());

  return Array.from({ length: dimensions[2] }, (_, k) =>
    Array.from(
      { length: VOXELS },
      (_, i) => voxelManager.getAtIndex(k * VOXELS + i) ?? 0
    )
  );
}

/** Checks that panes drew from the voxels of the phase that each one shows. */
async function expectVoxels(...panes) {
  await settle();
  for (const pane of panes) {
    expect(texelsOf(pane)).toEqual(voxelsOf(pane));
  }
}

const EMPTY = new Array(VOXELS).fill(0);
/** The values of the slices of a phase, 0 for a slice that is not in the list. */
const slicesOf = (phase, slices = FULL) =>
  FULL.map((slice) =>
    slices.includes(slice) ? valuesOf({ phase, slice }) : EMPTY
  );

/** The canvas whose WebGL context draws a pane. */
const canvasOf = (pane) =>
  pane
    .getRenderingEngine()
    .getOffscreenMultiRenderWindow(pane.id)
    .getOpenGLRenderWindow()
    .getCanvas();

/** Moves the plane of panes by one step, forth and then back. */
async function scroll(...panes) {
  for (const pane of panes) {
    pane.scroll(pane.getSliceIndex() ? -1 : 1);
  }
  await settle();
}

/** After a lost context, the engine reads back whether a canvas has a picture. */
function createOpaque2DStandIn(canvas) {
  const context = create2DStandIn(canvas);

  context.getImageData = (_x, _y, width, height) => ({
    width,
    height,
    data: new Uint8ClampedArray(4 * width * height).fill(255),
  });

  return context;
}

beforeEach(() => {
  requests = new Map();
  engines = new Map();
  drawn = new Map();
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = setTimeout(() => {
      pendingFrames.delete(id);
      callback(performance.now());
    });

    pendingFrames.add(id);
    return id;
  });
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    pendingFrames.delete(id);
    clearTimeout(id);
  });
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (type) {
      return type === '2d'
        ? (this.standIn2D ||= createOpaque2DStandIn(this))
        : (this.standInGL ||= createTextureMemory(this));
    });
  ['clientWidth', 'clientHeight'].forEach((key) =>
    jest
      .spyOn(HTMLCanvasElement.prototype, key, 'get')
      .mockImplementation(() => PANE_SIZE)
  );
  resetInitialization();
  init();
  metaData.addProvider(provider, 10000);
  registerImageLoader('nm', (imageId) => ({
    promise: new Promise((resolve, reject) =>
      requests.set(imageId, { resolve, reject })
    ),
  }));
  volumeLoader.registerVolumeLoader(
    'dynamic',
    cornerstoneStreamingDynamicImageVolumeLoader
  );
});

afterEach(async () => {
  engines.forEach((engine) => engine.destroy());
  getVolume()?.cancelLoading();
  await answer();
  cache.purgeCache();
  unregisterAllImageLoaders();
  displaySetRegistry.clear();
  metaData.removeProvider(provider);
  document.body.innerHTML = '';
  jest.restoreAllMocks();
  resetInitialization();
  pendingFrames.clear();
  takeUploads();
});

describe('images that arrive', () => {
  it.each([
    ['from the back', (ids) => [...ids].reverse()],
    [
      'mixed over the phases',
      (ids) =>
        [...ids].sort(
          (a, b) => ((ids.indexOf(a) * 5) % 13) - ((ids.indexOf(b) * 5) % 13)
        ),
    ],
  ])('each show in the panes of their phase, %s', async (_name, inOrder) => {
    const volume = await createSeries();
    const follows = await openPane('follows');
    const own = await openPane('own', { phase: 2 });
    const arrived = new Set();

    await expectVoxels(follows, own);
    expect(texelsOf(own)).toEqual(slicesOf(2, []));

    for (const imageId of inOrder(volume.imageIds)) {
      await answer([imageId]);
      arrived.add(imageId);
      // The panes draw an incomplete phase, and then the one after it.
      await scroll(follows, own);
      await expectVoxels(follows, own);
      [
        [follows, 1],
        [own, 2],
      ].forEach(([pane, phase]) =>
        expect(texelsOf(pane)).toEqual(
          slicesOf(
            phase,
            idsOf(phase)
              .filter((id) => arrived.has(id))
              .map((id) => placeOf(id).slice)
          )
        )
      );
    }
  });

  it('show without a step of the user', async () => {
    await createSeries();

    const pane = await openPane('pane');

    for (const slice of [2, 0, 3, 1]) {
      await answer(idsOf(1, [slice]));
      // A plane across the slices is drawn at most once in 100 ms.
      await wait(120);
      await expectVoxels(pane);
    }
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('take the place of the reduced stage that another pane asked for', async () => {
    const volume = await createSeries();
    const [small, lossy] = idsOf(1);

    [small, lossy].forEach((imageId) =>
      loadAndCacheImage(imageId, {
        retrieveOptions: { imageQualityStatus: ImageQualityStatus.LOSSY },
      })
    );
    await answer([small], {
      size: 2,
      values: [1, 2, 3, 4],
      quality: ImageQualityStatus.SUBRESOLUTION,
    });
    await answer([lossy], {
      values: new Array(VOXELS).fill(7),
      quality: ImageQualityStatus.LOSSY,
    });

    const pane = await openPane('pane');

    await scroll(pane);
    await expectVoxels(pane);
    // The reduced image is spread over its slice.
    expect(new Set(texelsOf(pane)[0])).toEqual(new Set([1, 2, 3, 4]));
    expect(texelsOf(pane)[1]).toEqual(new Array(VOXELS).fill(7));

    await answer([lossy]);
    await scroll(pane);
    await expectVoxels(pane);
    expect(new Set(texelsOf(pane)[0])).toEqual(new Set([1, 2, 3, 4]));
    expect(texelsOf(pane)[1]).toEqual(valuesOf({ phase: 1, slice: 1 }));

    await answer();
    await scroll(pane);
    expect(volume.loadStatus.loaded).toBe(true);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('show after a failure, once a retry brings them', async () => {
    await createSeries();

    const pane = await openPane('pane');

    await answer(idsOf(1, [1]), { error: 'HTTP 500' });
    await answer();
    expect(getVolume().loadStatus).toMatchObject({
      loaded: false,
      loading: false,
    });
    await scroll(pane);
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1, [0, 2, 3]));

    getVolume().load();
    await answer();
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('widen the texture of a volume whose type they do not fit', async () => {
    await createSeries();

    const pane = await openPane('pane');
    const wide = new Array(VOXELS).fill(0.5);

    await answer(idsOf(1, [0, 1]));
    await scroll(pane);
    await answer(idsOf(1, [2]), { values: wide, ArrayType: Float32Array });
    await answer();
    await scroll(pane);
    await expectVoxels(pane);
    expect(texelsOf(pane)[2]).toEqual(wide);
    expect(texelsOf(pane)[1]).toEqual(valuesOf({ phase: 1, slice: 1 }));
  });
});

// The volume listens to the cache while it loads only.
describe('images that change while the volume does not load', () => {
  it('show when they were there before the load', async () => {
    const volume = await createSeries();
    const load = jest.spyOn(volume, 'load').mockImplementation(() => {});
    const pane = await openPane('pane');

    await expectVoxels(pane);
    for (const imageId of idsOf(1, [3, 1])) {
      cache.putImageSync(imageId, makeImage(imageId));
      await scroll(pane);
      await expectVoxels(pane);
    }
    expect(texelsOf(pane)).toEqual(slicesOf(1, [1, 3]));
    load.mockRestore();
  });

  it('show when they arrive after a cancel', async () => {
    await createSeries();

    const pane = await openPane('pane');

    await answer(idsOf(1, [0]));
    getVolume().cancelLoading();
    for (const slice of [3, 1]) {
      await answer(idsOf(1, [slice]));
      await scroll(pane);
      await expectVoxels(pane);
    }
    expect(texelsOf(pane)).toEqual(slicesOf(1, [0, 1, 3]));

    getVolume().load();
    await answer();
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('show when another pane loads the one that failed', async () => {
    await createSeries();

    const pane = await openPane('pane');
    const [failed] = idsOf(1, [2]);

    await answer([failed], { error: 'HTTP 500' });
    await answer();
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1, [0, 1, 3]));

    cache.putImageSync(failed, makeImage(failed));
    await scroll(pane);
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('show their new voxels when the image of a slice is replaced', async () => {
    const pane = await openLoadedPane();
    const [replaced] = idsOf(1, [1]);
    const values = new Array(VOXELS).fill(77);

    cache.removeImageLoadObject(replaced, { force: true });
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1, [0, 2, 3]));

    cache.putImageSync(replaced, makeImage(replaced, { values }));
    await scroll(pane);
    expect(texelsOf(pane)[1]).toEqual(values);
    expect(texelsOf(pane)[0]).toEqual(valuesOf({ phase: 1, slice: 0 }));
  });

  it('show the image that takes the place of a reduced one', async () => {
    await createSeries();

    const pane = await openPane('pane');
    const [imageId] = idsOf(1, [2]);

    getVolume().cancelLoading();
    await answer();
    cache.removeImageLoadObject(imageId, { force: true });
    cache.setPartialImage(
      imageId,
      makeImage(imageId, {
        size: 2,
        values: [1, 2, 3, 4],
        quality: ImageQualityStatus.SUBRESOLUTION,
      })
    );
    await scroll(pane);
    await expectVoxels(pane);
    expect(new Set(texelsOf(pane)[2])).toEqual(new Set([1, 2, 3, 4]));

    cache.setPartialImage(imageId, makeImage(imageId));
    await scroll(pane);
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('show a reduced image in the place of a full or a reduced one', async () => {
    const pane = await openLoadedPane();
    const [imageId] = idsOf(1, [2]);

    for (const values of [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ]) {
      cache.removeImageLoadObject(imageId, { force: true });
      cache.setPartialImage(
        imageId,
        makeImage(imageId, {
          size: 2,
          values,
          quality: ImageQualityStatus.SUBRESOLUTION,
        })
      );
      await scroll(pane);
      // Spread over the slice, and not the voxels of the image before it.
      expect(new Set(texelsOf(pane)[2])).toEqual(new Set(values));
    }
  });
});

describe('another phase', () => {
  it('shows forward, back and after a series of quick changes', async () => {
    const pane = await openLoadedPane();
    const volume = getVolume();

    for (const phase of [2, 3, 2, 1, 3, 1]) {
      volume.dimensionGroupNumber = phase;
      await expectVoxels(pane);
      expect(texelsOf(pane)).toEqual(slicesOf(phase));
    }

    // Several changes before one frame, and one more in the frame after it.
    [2, 3, 1, 2].forEach((phase) => (volume.dimensionGroupNumber = phase));
    await wait();
    volume.dimensionGroupNumber = 3;
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(3));
    volume.scroll(1);
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('shows in one pane without the others', async () => {
    const own = await openLoadedPane();
    const follows = await openPane('follows');

    for (const [phase, shared] of [
      [3, 1],
      [2, 1],
      [2, 3],
      [undefined, 3],
      [1, 3],
      [undefined, 2],
    ]) {
      getVolume().dimensionGroupNumber = shared;
      own.setViewState({ dimensionGroupNumber: phase });
      await expectVoxels(own, follows);
      expect(texelsOf(own)).toEqual(slicesOf(phase ?? shared));
      expect(texelsOf(follows)).toEqual(slicesOf(shared));
    }
  });

  it('leaves nothing of the one before where it has not arrived', async () => {
    await createSeries();

    const pane = await openPane('pane');

    await answer(idsOf(1));
    await answer(idsOf(2, [3, 0]));
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));

    getVolume().dimensionGroupNumber = 2;
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(2, [0, 3]));
    await answer(idsOf(2, [1]));
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(2, [0, 1, 3]));

    getVolume().dimensionGroupNumber = 3;
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(3, []));
    getVolume().dimensionGroupNumber = 1;
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
    await answer();
    getVolume().dimensionGroupNumber = 2;
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(2));
  });

  it('leaves nothing of the one before where it has no image', async () => {
    const pane = await openLoadedPane({}, [FULL, [1, 3], [0], FULL]);

    for (const [phase, slices] of [
      [2, [1, 3]],
      [3, [0]],
      [2, [1, 3]],
      [4, FULL],
      [3, [0]],
      [1, FULL],
    ]) {
      getVolume().dimensionGroupNumber = phase;
      await expectVoxels(pane);
      expect(texelsOf(pane)).toEqual(slicesOf(phase, slices));
    }
  });
});

describe('an edit of the voxels', () => {
  const FIRST = 0;
  const LAST = VOXELS - 1;
  /** Writes two voxels of a slice of the phase that the volume shows. */
  const write = (slice, value) =>
    [FIRST, LAST].forEach((i) =>
      getVolume().voxelManager.setAtIndex(slice * VOXELS + i, value)
    );

  it.each([
    ['volume.markFrameModified', (volume) => volume.markFrameModified(2)],
    ['volume.modified', (volume) => volume.modified()],
    ['volume.invalidate', (volume) => volume.invalidate()],
    ['volume.imageData.modified', (volume) => volume.imageData.modified()],
  ])('shows after %s', async (_name, announce) => {
    const pane = await openLoadedPane();

    for (const value of [55, 66]) {
      write(2, value);
      announce(getVolume());
      pane.render();
      await expectVoxels(pane);
      expect(texelsOf(pane)[2][FIRST]).toBe(value);
      expect(texelsOf(pane)[2][LAST]).toBe(value);
    }
  });

  // `imageData.modified()` names no slice, so the marks of others do not tell
  // that this edit is known.
  it.each([
    [
      'a mark of another slice before it',
      (volume) => {
        volume.markFrameModified(1);
        write(2, 55);
        volume.imageData.modified();
      },
    ],
    [
      'a mark of another slice after it',
      (volume) => {
        write(2, 55);
        volume.imageData.modified();
        volume.markFrameModified(1);
      },
    ],
    [
      'a mark outside the volume, which stays',
      (volume) => {
        // The number of an image of the series, and not of a slice.
        volume.vtkOpenGLTexture.setUpdatedFrame(6);
        write(2, 55);
        volume.imageData.modified();
      },
    ],
    [
      'an image of another phase that arrives with it',
      (volume) => {
        const [imageId] = idsOf(2, [0]);

        cache.removeImageLoadObject(imageId, { force: true });
        volume.load();
        arrive(imageId);
        write(2, 55);
        volume.imageData.modified();
      },
    ],
  ])(
    'shows after volume.imageData.modified, with %s',
    async (_name, change) => {
      const pane = await openLoadedPane();

      change(getVolume());
      pane.render();
      await expectVoxels(pane);
      expect(texelsOf(pane)[2][FIRST]).toBe(55);
      await scroll(pane);
      await expectVoxels(pane);
    }
  );

  it('shows in each pane that has the phase, and in no other', async () => {
    const follows = await openLoadedPane();
    const same = await openPane('same', { phase: 1 });
    const other = await openPane('other', { phase: 2 });

    write(1, 99);
    getVolume().markFrameModified(1);
    [follows, same, other].forEach((pane) => pane.render());
    await expectVoxels(follows, same, other);
    expect(texelsOf(follows)[1][FIRST]).toBe(99);
    expect(texelsOf(same)[1][FIRST]).toBe(99);
    expect(texelsOf(other)).toEqual(slicesOf(2));
  });

  it('is still there after a visit to another phase', async () => {
    const pane = await openLoadedPane();

    getVolume().dimensionGroupNumber = 2;
    await expectVoxels(pane);
    write(0, 88);
    getVolume().markFrameModified(0);
    getVolume().dimensionGroupNumber = 3;
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(3));
    getVolume().dimensionGroupNumber = 2;
    await expectVoxels(pane);
    expect(texelsOf(pane)[0][FIRST]).toBe(88);
  });

  it('shows when it gives the volume a wider type', async () => {
    const pane = await openLoadedPane();

    write(3, 0.25);
    getVolume().markFrameModified(3);
    pane.render();
    await expectVoxels(pane);
    expect(texelsOf(pane)[3][FIRST]).toBe(0.25);
    expect(texelsOf(pane)[0]).toEqual(valuesOf({ phase: 1, slice: 0 }));
  });
});

// A stroke that is not stored yet lies over the image of its slice. Only what
// draws the image sees it.
describe('what is drawn over an image', () => {
  const SLICE = 2;
  const MARK = 55;

  /** Lays marks over an image, by the index of the voxel. */
  function cover(imageId) {
    const { voxelManager } = cache.getImage(imageId);
    const marks = new Map();
    const remove = VoxelManager.setRenderOverlay(
      voxelManager,
      new VoxelManager(voxelManager.dimensions, {
        _get: (index) => marks.get(index) ?? voxelManager.getAtIndex(index),
        _getConstructor: () => voxelManager.getConstructor(),
        _getScalarData: () =>
          voxelManager.getScalarData().map((value, i) => marks.get(i) ?? value),
      })
    );

    return { marks, remove };
  }

  it('shows on its phase only, follows its marks, and goes', async () => {
    const pane = await openLoadedPane();
    const other = await openPane('other', { phase: 2 });
    const volume = getVolume();
    const stored = valuesOf({ phase: 1, slice: SLICE });
    const drawnWith = (marks) =>
      stored.map((value, i) => (marks.includes(i) ? MARK : value));
    const { marks, remove } = cover(idsOf(1, [SLICE])[0]);
    const redraw = async () => {
      pane.render();
      other.render();
      await settle();
      expect(texelsOf(other)).toEqual(slicesOf(2));

      return texelsOf(pane);
    };

    // The marks come one after another. The object that holds them stays.
    for (const at of [3, 7]) {
      marks.set(at, MARK);
      announceSliceEdit(volume, [SLICE]);
      expect((await redraw())[SLICE]).toEqual(drawnWith([...marks.keys()]));
    }
    marks.delete(3);
    announceSliceEdit(volume, [SLICE]);
    expect((await redraw())[SLICE]).toEqual(drawnWith([7]));

    remove();
    announceSliceEdit(volume, [SLICE]);
    expect(await redraw()).toEqual(slicesOf(1));
    // Nothing of it was stored.
    expect(voxelsOf(pane)).toEqual(slicesOf(1));
  });

  it('shows without a mark once it is there, and goes the same way', async () => {
    const pane = await openLoadedPane();
    const { marks, remove } = cover(idsOf(1, [SLICE])[0]);

    marks.set(3, MARK);
    await scroll(pane);
    expect(texelsOf(pane)[SLICE][3]).toBe(MARK);
    remove();
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });
});

describe('the storage of the texture', () => {
  it('is filled again after a lost context', async () => {
    const pane = await openLoadedPane();
    const canvas = canvasOf(pane);

    canvas.loseContext();
    // The phase and the voxels change while nothing can be drawn.
    getVolume().dimensionGroupNumber = 2;
    getVolume().voxelManager.setAtIndex(5, 44);
    getVolume().markFrameModified(0);
    await settle();
    canvas.restoreContext();
    await expectVoxels(pane);
    expect(texelsOf(pane)[0][5]).toBe(44);
    expect(texelsOf(pane).slice(1)).toEqual(slicesOf(2).slice(1));

    canvas.loseContext();
    canvas.restoreContext();
    await scroll(pane);
    await expectVoxels(pane);
  });

  it('is filled again after a lost context while images arrive', async () => {
    await createSeries();

    const pane = await openPane('pane');
    const canvas = canvasOf(pane);

    await answer(idsOf(1, [0, 1]));
    await scroll(pane);
    canvas.loseContext();
    await answer(idsOf(1, [2]));
    canvas.restoreContext();
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1, [0, 1, 2]));
    await answer();
    await scroll(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(1));
  });

  it('follows the panes of two engines, which take turns with it', async () => {
    const left = await openLoadedPane();
    const right = await openPane('right', { engineId: 'right' });
    const own = await openPane('own', { engineId: 'right', phase: 3 });

    for (const phase of [1, 2]) {
      getVolume().dimensionGroupNumber = phase;
      for (const pane of [left, right, left, own, right]) {
        await scroll(pane);
        await expectVoxels(pane);
        expect(texelsOf(pane)).toEqual(slicesOf(pane === own ? 3 : phase));
      }
    }
  });

  it('serves a pane that is opened later, and one that is opened again', async () => {
    const first = await openLoadedPane();

    getVolume().dimensionGroupNumber = 2;
    await scroll(first);

    const second = await openPane('second');

    await expectVoxels(first, second);
    engines.get('left').disableElement('pane');
    getVolume().dimensionGroupNumber = 3;
    await expectVoxels(second);
    engines.get('left').disableElement('second');
    getVolume().voxelManager.setAtIndex(0, 33);
    getVolume().modified();

    const third = await openPane('third');

    await expectVoxels(third);
    expect(texelsOf(third)[0][0]).toBe(33);
  });
});

describe('a 3D view beside a pane', () => {
  it('draws the voxels of its phase, and sends what changed only', async () => {
    const slab = await openLoadedPane();
    const view = await openPane('view', { type: ViewportType.VOLUME_3D });
    const volume = getVolume();

    await expectVoxels(slab, view);
    takeUploads();
    for (let i = 1; i < 4; i++) {
      view.setDisplaySetAppearance('nm', {
        voiRange: { lower: i, upper: 3000 },
      });
      await scroll(slab);
    }
    expect(takeUploads()).toEqual([]);

    volume.dimensionGroupNumber = 3;
    await expectVoxels(slab, view);
    expect(texelsOf(view)).toEqual(slicesOf(3));
    expect(takeUploads().sort()).toEqual(FULL);

    volume.voxelManager.setAtIndex(VOXELS, 7);
    volume.markFrameModified(1);
    view.render();
    slab.render();
    await expectVoxels(slab, view);
    expect(texelsOf(view)[1][0]).toBe(7);
    expect(takeUploads()).toEqual([1]);

    volume.voxelManager.setAtIndex(0, 8);
    volume.imageData.modified();
    view.render();
    slab.render();
    await expectVoxels(slab, view);
    expect(texelsOf(view)[0][0]).toBe(8);

    view.setViewState({ dimensionGroupNumber: 2 });
    await expectVoxels(slab, view);
    expect(texelsOf(view)).toEqual(slicesOf(2));
    expect(texelsOf(slab)[0][0]).toBe(8);
  });
});

describe('what is sent to the GPU', () => {
  /** Opens three panes on the shared texture, and one on a phase of its own. */
  async function openPanes() {
    const panes = [
      await openLoadedPane({ orientation: OrientationAxis.AXIAL }),
      await openPane('sagittal'),
      await openPane('coronal', { orientation: OrientationAxis.CORONAL }),
      await openPane('own', { phase: 2 }),
    ];

    await scroll(...panes);
    await expectVoxels(...panes);
    takeUploads();

    return panes;
  }

  it.each([
    ['scrolls', (pane, i) => pane.scroll(i % 2 ? -1 : 1)],
    ['zooms', (pane, i) => pane.setZoom(1.1 + i / 10)],
    ['pans', (pane, i) => pane.setPan([i + 1, -i])],
    ['turns the picture', (pane, i) => pane.setViewState({ rotation: i + 5 })],
    [
      'turns the plane',
      (pane, i) =>
        pane.setViewState({
          orientation: {
            viewPlaneNormal: [Math.sin(i + 1), Math.cos(i + 1), 0],
            viewUp: [0, 0, 1],
          },
        }),
    ],
    [
      'changes the window',
      (pane, i) =>
        pane.setDisplaySetAppearance('nm', {
          voiRange: { lower: i, upper: 3000 },
        }),
    ],
    [
      'changes the slab',
      (pane, i) =>
        pane.setDisplaySetAppearance('nm', {
          slabThickness: 2 + i / 4,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        }),
    ],
  ])('is nothing while the user %s', async (_name, step) => {
    const panes = await openPanes();
    let draws = 0;

    panes.forEach(({ element }) =>
      element.addEventListener(Events.IMAGE_RENDERED, () => draws++)
    );
    for (let i = 0; i < 3; i++) {
      panes.forEach((pane) => step(pane, i));
      await settle();
    }
    expect(draws).toBeGreaterThanOrEqual(3 * panes.length);
    expect(takeUploads()).toEqual([]);
    await expectVoxels(...panes);
  });

  /** Draws the panes again, and gives the slices that were sent for it. */
  async function redraw(panes) {
    await scroll(...panes);
    await expectVoxels(...panes);

    return takeUploads();
  }

  it('is one slice for one that changed, once for each texture', async () => {
    const panes = await openPanes();
    const volume = getVolume();

    volume.voxelManager.setAtIndex(2 * VOXELS, 5);
    volume.markFrameModified(2);
    expect(await redraw(panes)).toEqual([2, 2]);
    expect(await redraw(panes)).toEqual([]);

    // As a stroke on a mask does it, twice before the panes draw again.
    [5, 6].forEach((value) => {
      volume.voxelManager.setAtIndex(VOXELS, value);
      announceSliceEdit(volume, [1]);
    });
    expect(await redraw(panes)).toEqual([1, 1]);
    expect(await redraw(panes)).toEqual([]);

    // Of one phase, and no event tells the volume of it.
    const [replaced] = idsOf(2, [3]);

    cache.removeImageLoadObject(replaced, { force: true });
    cache.putImageSync(replaced, makeImage(replaced));
    volume.voxelManager.invalidateSlice(3);
    expect(await redraw(panes)).toEqual([3]);
    expect(await redraw(panes)).toEqual([]);
  });

  it('is every slice, once, for a change that names none', async () => {
    const panes = await openPanes();
    const volume = getVolume();
    const modify = () => volume.imageData.modified();
    const edit = () => announceSliceEdit(volume, [1]);
    const mark = () => volume.markFrameModified(1);

    // The edits before and after it name their slice, and not the ones that it
    // changed.
    for (const changes of [
      [modify],
      [edit, modify],
      [modify, edit],
      [mark, modify],
      [modify, mark],
      [edit, modify, edit],
    ]) {
      edit();
      expect(await redraw(panes)).toEqual([1, 1]);
      changes.forEach((change) => change());
      expect((await redraw(panes)).sort()).toEqual(
        FULL.flatMap((slice) => [slice, slice])
      );
      expect(await redraw(panes)).toEqual([]);
    }
  });

  it('is each arriving slice of the phase, and nothing for the ones that miss', async () => {
    await createSeries([FULL, [1, 3], FULL]);

    const pane = await openPane('pane');

    await scroll(pane);
    expect(takeUploads()).toEqual([]);
    await answer(idsOf(1, [2]));
    await answer(idsOf(1, [0]), { error: 'HTTP 500' });
    await scroll(pane);
    await scroll(pane);
    await expectVoxels(pane);
    expect(takeUploads()).toEqual([2]);

    await answer();
    getVolume().dimensionGroupNumber = 2;
    await scroll(pane);
    await expectVoxels(pane);
    takeUploads();
    await scroll(pane);
    expect(takeUploads()).toEqual([]);
  });

  it('is each slice once for another phase, whatever the number of panes', async () => {
    const panes = (await openPanes()).slice(0, 3);

    engines.get('left').disableElement('own');
    for (const phase of [2, 3, 1]) {
      getVolume().dimensionGroupNumber = phase;
      await scroll(...panes);
      await expectVoxels(...panes);
      expect(takeUploads().sort()).toEqual(FULL);
    }
  });

  it('is a slice again whose upload threw', async () => {
    const pane = await openLoadedPane();
    const gl = canvasOf(pane).getContext('webgl2');
    const { texSubImage3D } = gl;

    jest.spyOn(console, 'error').mockImplementation(() => {});
    gl.texSubImage3D = (...args) => {
      if (args[4] === 1) {
        throw new Error('the upload threw');
      }
      texSubImage3D(...args);
    };
    getVolume().dimensionGroupNumber = 2;
    await settle();
    expect(texelsOf(pane)[1]).toEqual(valuesOf({ phase: 1, slice: 1 }));

    gl.texSubImage3D = texSubImage3D;
    pane.render();
    await settle();
    await scroll(pane);
    await expectVoxels(pane);
    expect(texelsOf(pane)).toEqual(slicesOf(2));
  });
});

// The texture notices an image that nobody told it of. It must not have to: a
// mark is also what makes a pane build its buffers again.
describe('the marks of the textures of a 4D volume', () => {
  /** Makes the shared texture and that of a pane, and gives the marked slices. */
  async function createTextures() {
    const volume = await createSeries();
    const [own] = defaultVolumeStrategyProvider({
      volume,
      viewportId: 'own',
      dimensionGroupNumber: 2,
    })[0].bindings();
    const textures = [volume.getFullResolutionTexture(), own.texture];
    const clear = () =>
      textures.forEach((texture) => texture.getUpdatedFrames().fill(null));
    const takeMarks = () => {
      const marks = textures.map((texture) =>
        FULL.filter((slice) => texture.getUpdatedFrames()[slice])
      );

      clear();
      return marks;
    };

    clear();
    return { volume, takeMarks, own: own.texture };
  }

  it('name each slice that arrives, is lost or fails and comes again', async () => {
    const { volume, takeMarks } = await createTextures();

    volume.load();
    await answer(idsOf(1, [2]));
    expect(takeMarks()).toEqual([[2], [2]]);
    // The cache tells of an image before its loader does.
    await answer(idsOf(3, [1]));
    expect(takeMarks()).toEqual([[1], [1]]);
    cache.removeImageLoadObject(idsOf(1, [2])[0], { force: true });
    expect(takeMarks()).toEqual([[2], [2]]);
    await answer(idsOf(1, [0]), { error: 'HTTP 500' });
    expect(takeMarks()).toEqual([[], []]);
    await answer();
    takeMarks();
    volume.load();
    await answer();
    expect(takeMarks()).toEqual([
      [0, 2],
      [0, 2],
    ]);
  });

  it('name the slice of a delivery, and again when its image reaches the cache', async () => {
    const { volume, takeMarks } = await createTextures();
    const [imageId] = idsOf(1, [3]);

    volume.load();
    volume.successCallback(
      imageId,
      makeImage(imageId, { quality: ImageQualityStatus.LOSSY })
    );
    expect(takeMarks()).toEqual([[3], [3]]);

    // Another pane brings the image, so the loader of the volume says nothing.
    cache.removeImageLoadObject(imageId, { force: true });
    takeMarks();
    cache.putImageSync(imageId, makeImage(imageId));
    expect(takeMarks()).toEqual([[3], [3]]);
  });

  it('name every slice after a change of phase', async () => {
    const { volume, takeMarks, own } = await createTextures();

    volume.dimensionGroupNumber = 3;
    expect(takeMarks()[0]).toEqual(FULL);
    volume.scroll(1);
    expect(takeMarks()[0]).toEqual(FULL);
    own.setDimensionGroupNumber(1);
    expect(takeMarks()).toEqual([[], FULL]);
  });

  it('name what an edit announces', async () => {
    const { volume, takeMarks } = await createTextures();

    volume.markFrameModified(1);
    expect(takeMarks()).toEqual([[1], [1]]);
    volume.modified();
    expect(takeMarks()).toEqual([FULL, FULL]);
    volume.invalidate();
    expect(takeMarks()).toEqual([FULL, FULL]);
  });

  it('name every slice when the volume gets a wider type', async () => {
    const { volume, takeMarks } = await createTextures();
    const [imageId] = idsOf(1);

    cache.putImageSync(imageId, makeImage(imageId));
    volume.voxelManager.setAtIndex(0, 0.25);
    expect(takeMarks()).toEqual([FULL, FULL]);
  });
});

describe('a random series of steps, several between two draws', () => {
  // More of them for a check by hand.
  const SEEDS = Number(process.env.DYNAMIC_TEXTURE_SEEDS ?? 4);

  /** A repeatable random number below `count`. */
  function randomOf(seed) {
    let state = seed;

    return (count) => {
      state = (state * 1664525 + 1013904223) >>> 0;

      return Math.floor((state / 2 ** 32) * count);
    };
  }

  it.each(Array.from({ length: SEEDS }, (_, seed) => seed + 1))(
    'leaves the voxels in every pane (%i)',
    async (seed) => {
      const random = randomOf(seed);
      const pick = (list) => list[random(list.length)];
      const volume = await createSeries(
        seed % 2 ? [FULL, FULL, FULL] : [FULL, [1, 3], [0, 1, 2]]
      );
      const panes = [
        await openPane('pane'),
        await openPane('own', { phase: 2 }),
        await openPane('right', { engineId: 'right' }),
      ];
      const edit = (announce) => () => {
        const slice = random(FULL.length);

        volume.voxelManager.setAtIndex(
          slice * VOXELS + random(VOXELS),
          random(3000)
        );
        announce(slice);
      };
      const steps = {
        deliver: () => arrive(pick([...requests.keys()])),
        deliverMany: () =>
          [...requests.keys()].slice(0, 3).forEach((id) => arrive(id)),
        fail: () => arrive(pick([...requests.keys()]), { error: 'HTTP 500' }),
        load: () => volume.load(),
        cancel: () => volume.cancelLoading(),
        phase: () => (volume.dimensionGroupNumber = 1 + random(3)),
        ownPhase: () =>
          pick(panes).setViewState({
            dimensionGroupNumber: pick([undefined, 1, 2, 3]),
          }),
        markOne: edit((slice) => volume.markFrameModified(slice)),
        markAll: edit(() => volume.modified()),
        imageData: edit(() => volume.imageData.modified()),
        // No event tells the volume of these two, unless it loads.
        remove: () => {
          const imageId = pick(volume.imageIds);

          if (cache.isLoaded(imageId)) {
            cache.removeImageLoadObject(imageId, { force: true });
          }
        },
        replace: () => {
          const imageId = pick(volume.imageIds);

          if (cache.isLoaded(imageId)) {
            const values = new Array(VOXELS).fill(random(3000));

            cache.removeImageLoadObject(imageId, { force: true });
            cache.putImageSync(imageId, makeImage(imageId, { values }));
          }
        },
        loseContext: () => {
          const canvas = canvasOf(pick(panes));

          canvas.loseContext();
          canvas.restoreContext();
        },
      };

      for (let i = 0; i < 40; i++) {
        const names = Array.from({ length: 1 + random(4) }, () =>
          pick(Object.keys(steps))
        );

        for (const name of names) {
          steps[name]();
          // An image reaches the cache a few turns after its answer. No pane
          // draws meanwhile.
          for (let turns = random(12); turns > 0; turns--) {
            await Promise.resolve();
          }
        }
        await settle();
        // The voxels of the volume, and not what it remembers of them.
        FULL.forEach((slice) => volume.voxelManager.invalidateSlice(slice));
        await scroll(...panes);
        for (const pane of panes) {
          expect({ i, names, pane: pane.id, texels: texelsOf(pane) }).toEqual({
            i,
            names,
            pane: pane.id,
            texels: voxelsOf(pane),
          });
        }
      }
    },
    20000
  );
});
