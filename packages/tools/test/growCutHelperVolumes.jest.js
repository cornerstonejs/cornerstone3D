import 'jest-canvas-mock';
import {
  cache,
  displaySetRegistry,
  Enums as CoreEnums,
  imageLoader,
  metaData,
  RenderingEngine,
  setRenderBackend,
  init as initCore,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  ClickSegmentTool,
  destroy as destroyTools,
  init as initTools,
  RegionSegmentPlusTool,
  RegionSegmentTool,
  segmentation,
  WholeBodySegmentTool,
} from '../src';
import {
  runGrowCutForBoundingBox,
  runGrowCutForSphere,
  runOneClickGrowCut,
} from '../src/utilities/segmentation/growCut';
import { holdSliceVolumes } from '../src/utilities/segmentation/growCut/helperVolumes';
import { computeSeedVolume } from '../src/utilities/segmentation/growCut/runGrowCut';

// Only the GPU work is replaced: without a step of the algorithm, the labels
// that come back are the seeds. The browser suite runs it on a real device.
jest.mock('../src/utilities/segmentation/growCut/runGrowCut', () => ({
  ...jest.requireActual('../src/utilities/segmentation/growCut/runGrowCut'),
  computeSeedVolume: jest.fn(),
}));

const SIZE = 24;
const DEPTH = 12;
const CENTER = [12, 12, 6];
const maxCacheSize = cache.getMaxCacheSize();
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const series = (name, count = DEPTH) =>
  Array.from({ length: count }, (_, k) => `test:${name}:${k}`);

/** Air with a ball of tissue in it, and a dense core for the whole body tool. */
function valueAt(x, y, z) {
  const distance = Math.hypot(...CENTER.map((c, i) => [x, y, z][i] - c));
  if (distance < 2.5) return 1200;
  return distance < 5 ? 1000 : -1000;
}

/** A bar on each slice of a series, by its values inside and outside. */
const BARS = { unevenBright: [1200, 1000], unevenDark: [0, 200] };
const isInBar = (x, y) => x >= 9 && x < 16 && y >= 3 && y < 21;

/** The slices of a series named `uneven...` make no regular volume. */
function metadata(type, imageId) {
  if (typeof imageId !== 'string' || !imageId.startsWith('test:')) return;
  const [, name, slice] = imageId.split(':');
  const position =
    Number(slice) + (name.startsWith('uneven') && slice > 6 ? 5 : 0);
  if (type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: 'frame',
      rows: SIZE,
      columns: SIZE,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, position],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: 1,
    };
  if (type === 'imagePixelModule')
    return {
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      samplesPerPixel: 1,
      pixelRepresentation: 1,
      photometricInterpretation: 'MONOCHROME2',
    };
  if (type === 'generalSeriesModule')
    return { modality: 'CT', seriesInstanceUID: name };
  if (type === 'voiLutModule')
    return { windowCenter: [0], windowWidth: [3000] };
}

function makeImage(imageId) {
  const [, name, slice] = imageId.split(':');
  const pixels = Int16Array.from({ length: SIZE * SIZE }, (_, i) => {
    const [x, y] = [i % SIZE, Math.floor(i / SIZE)];
    const bar = BARS[name];
    return bar ? bar[isInBar(x, y) ? 0 : 1] : valueAt(x, y, Number(slice));
  });
  return {
    imageId,
    width: SIZE,
    height: SIZE,
    rows: SIZE,
    columns: SIZE,
    numberOfComponents: 1,
    slope: 1,
    intercept: 0,
    windowCenter: 0,
    windowWidth: 3000,
    minPixelValue: -1000,
    maxPixelValue: 1200,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    dataType: 'Int16Array',
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      scalarData: pixels,
      numberOfComponents: 1,
    }),
  };
}

/** Everything that the cache holds. */
const held = () => ({
  volumes: cache.getVolumes().map(({ volumeId }) => volumeId),
  images: [...cache._imageCache.keys()],
  bytes: cache.getCacheSize(),
});

let engine;
function openPane() {
  const element = document.createElement('div');
  for (const key of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ])
    Object.defineProperty(element, key, { value: 240 });
  element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 240,
    height: 240,
    right: 240,
    bottom: 240,
  });
  document.body.appendChild(element);
  engine = new RenderingEngine('engine');
  engine.enableElement({
    viewportId: 'pane',
    type: CoreEnums.ViewportType.PLANAR,
    element,
  });
  return engine.getViewport('pane');
}

/** A pane that shows the slice through the ball, with an empty mask. */
async function mountMask(name, { volumeId } = {}) {
  const imageIds = series(name);
  if (volumeId) {
    const volume = await volumeLoader.createAndCacheVolume(volumeId, {
      imageIds,
    });
    volume.load();
  }
  for (const id of imageIds) await imageLoader.loadAndCacheImage(id);
  const viewport = openPane();
  displaySetRegistry.add(name, { imageIds, volumeId });
  await viewport.setDisplaySets({
    displaySetId: name,
    options: volumeId
      ? { orientation: CoreEnums.OrientationAxis.AXIAL }
      : undefined,
  });
  await viewport.setImageIdIndex?.(CENTER[2]);
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: 'mask',
      segments: { 1: { label: 'one' }, 2: { label: 'two' } },
      representation: {
        type: 'Labelmap',
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds: imageIds,
          referencedVolumeId: volumeId,
        },
      },
    },
  ]);
  segmentation.segmentIndex.setActiveSegmentIndex('mask', 1);
  await wait(50);
  history.clear();
  const world = [...CENTER];
  const event = (at = world) => ({
    detail: {
      element: viewport.element,
      currentPoints: { world: at, canvas: viewport.worldToCanvas(at) },
    },
    preventDefault() {},
  });
  return {
    viewport,
    imageIds,
    event,
    painted: () =>
      masks.reduce(
        (sum, { voxelManager }) =>
          sum + voxelManager.getScalarData().filter(Boolean).length,
        0
      ),
  };
}

const activate = (tool) => Object.assign(tool, { mode: 'Active' });

/** One use of each tool, as its mouse events make it. */
const uses = {
  async RegionSegment({ event }, tool = activate(new RegionSegmentTool())) {
    expect(await tool.preMouseDownCallback(event())).toBe(true);
    tool._dragCallback(event([CENTER[0] + 8, CENTER[1], CENTER[2]]));
    await tool._endCallback(event());
    return tool;
  },
  async RegionSegmentPlus(
    { event, viewport },
    tool = activate(new RegionSegmentPlusTool())
  ) {
    tool.onMouseStable(event().detail.currentPoints.world, viewport.element);
    expect(viewport.element.style.cursor).toBe('copy');
    expect(await tool.preMouseDownCallback(event())).toBe(true);
    return tool;
  },
  async WholeBodySegment(
    { event },
    tool = activate(new WholeBodySegmentTool())
  ) {
    expect(
      await tool.preMouseDownCallback(event([CENTER[0], 1, CENTER[2]]))
    ).toBe(true);
    tool._dragCallback(event([CENTER[0], SIZE - 2, CENTER[2]]));
    await tool._endCallback(event());
    return tool;
  },
  async ClickSegment({ event }, tool = activate(new ClickSegmentTool())) {
    await tool.runHoverProbe(event());
    await wait();
    expect(await tool.preMouseDownCallback(event())).toBe(true);
    await wait();
    return tool;
  },
};

beforeAll(() => {
  window.devicePixelRatio = 1;
  global.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  initCore({});
  setRenderBackend('cpu');
});

beforeEach(() => {
  computeSeedVolume.mockReset();
  computeSeedVolume.mockResolvedValue(undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  initTools();
  metaData.addProvider(metadata, 10000);
  imageLoader.registerImageLoader('test', (imageId) => ({
    promise: Promise.resolve(makeImage(imageId)),
  }));
});

afterEach(async () => {
  engine?.destroy();
  engine = undefined;
  destroyTools();
  await wait();
  cache.setMaxCacheSize(maxCacheSize);
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeProvider(metadata);
  document.body.innerHTML = '';
  jest.restoreAllMocks();
});

afterAll(() => imageLoader.unregisterAllImageLoaders());

describe('the runners', () => {
  const VOLUME = 'cornerstoneStreamingImageVolume:ct';
  const region = {
    boundingBox: { ijkTopLeft: [2, 2, 1], ijkBottomRight: [21, 21, 10] },
  };
  const runners = [
    [
      'sphere',
      (viewport, options = {}) =>
        runGrowCutForSphere(
          VOLUME,
          { center: CENTER, radius: 8 },
          viewport,
          options
        ),
    ],
    [
      'bounding box',
      (viewport, options = {}) =>
        runGrowCutForBoundingBox(VOLUME, region, { viewport, ...options }),
    ],
    [
      'one click',
      (viewport, options = {}) =>
        runOneClickGrowCut({
          referencedVolumeId: VOLUME,
          worldPosition: [CENTER[0] + 3, CENTER[1], CENTER[2]],
          options: { viewport, ...options },
        }),
    ],
  ];

  it.each(runners)(
    'the %s runner leaves only the labelmap that it returns',
    async (_, run) => {
      const { viewport } = await mountMask('ct', { volumeId: VOLUME });
      const before = held();
      let reference;
      computeSeedVolume.mockImplementation(async (volume) => {
        reference = volume;
        // The helper is complete while the algorithm reads it.
        expect(volume.voxelManager.getCompleteScalarDataArray()).toContain(
          1000
        );
      });

      const labelmap = await run(viewport);

      const values = labelmap.voxelManager.getCompleteScalarDataArray();
      expect(new Set(values).size).toBe(3); // unlabeled, positive, negative
      expect(held()).toEqual({
        volumes: [...before.volumes, labelmap.volumeId],
        images: [...before.images, ...labelmap.imageIds],
        bytes: before.bytes + values.length,
      });
      expect(cache.getVolume(reference.volumeId)).toBe(
        reference.volumeId === VOLUME ? reference : undefined
      );
    }
  );

  it.each(runners)(
    'the %s runner leaves nothing when the algorithm fails',
    async (_, run) => {
      const { viewport } = await mountMask('ct', { volumeId: VOLUME });
      const before = held();
      computeSeedVolume.mockRejectedValue(new Error('no WebGPU adapter'));

      await expect(run(viewport)).rejects.toThrow('no WebGPU adapter');
      expect(held()).toEqual(before);
    }
  );

  it.each(runners)(
    'the %s runner leaves nothing when the seeds cannot be set',
    async (_, run) => {
      const { viewport } = await mountMask('ct', { volumeId: VOLUME });
      const before = held();
      const create = volumeLoader.createAndCacheDerivedLabelmapVolume;
      const seeded = jest.fn(() => {
        throw new Error('seed');
      });
      jest
        .spyOn(volumeLoader, 'createAndCacheDerivedLabelmapVolume')
        .mockImplementation((...args) => {
          const labelmap = create(...args);
          labelmap.voxelManager.setAtIndex = seeded;
          return labelmap;
        });

      await expect(run(viewport)).rejects.toThrow('seed');
      expect(seeded).toHaveBeenCalled();
      expect(held()).toEqual(before);
    }
  );

  it.each(runners)(
    'the %s runner leaves nothing when its volumes do not fit',
    async (_, run) => {
      const { viewport } = await mountMask('ct', { volumeId: VOLUME });
      const before = held();
      // The copy of a region takes four bytes for each voxel, and the labels
      // of it take one more. This leaves room for the copy only.
      const copies = { sphere: 17 ** 3, 'bounding box': 20 * 20 * 10 };
      cache.setMaxCacheSize(before.bytes + (copies[_] ?? 0) * 4 + 100);

      await expect(run(viewport)).rejects.toThrow();
      expect(computeSeedVolume).not.toHaveBeenCalled();
      expect(held()).toEqual(before);
    }
  );
});

it('leaves no sub-volume when the source cannot give its voxels', async () => {
  const volumeId = 'cornerstoneStreamingImageVolume:ct';
  await mountMask('ct', { volumeId });
  const before = held();
  jest
    .spyOn(cache.getVolume(volumeId).voxelManager, 'getCompleteScalarDataArray')
    .mockImplementation(() => {
      throw new RangeError('Array buffer allocation failed');
    });

  expect(() =>
    utilities.createSubVolume(
      volumeId,
      { minX: 1, maxX: 5, minY: 1, maxY: 5, minZ: 1, maxZ: 5 },
      { targetBuffer: { type: 'Float32Array' } }
    )
  ).toThrow('allocation');
  expect(held()).toEqual(before);
});

describe.each([
  ['a volume', 'ct', { volumeId: 'cornerstoneStreamingImageVolume:ct' }],
  ['a stack that makes no regular volume', 'uneven', {}],
])('the tools on %s', (_, name, mount) => {
  const names = Object.keys(uses).filter(
    // This tool needs a pane that draws a volume.
    (tool) => mount.volumeId || tool !== 'WholeBodySegment'
  );

  it.each(names)(
    '%s keeps its result and nothing else, also after a refinement and undo',
    async (toolName) => {
      const pane = await mountMask(name, mount);
      const before = held();
      const tool = await uses[toolName](pane);

      const count = pane.painted();
      expect(count).toBeGreaterThan(0);
      expect(held()).toEqual(before);
      expect(history.canUndo).toBe(true);

      for (const step of ['expand', 'shrink', 'refresh']) {
        tool[step]();
        await wait();
        expect(held()).toEqual(before);
      }
      const refined = pane.painted();
      expect(refined).toBeGreaterThan(0);

      // Undo and Redo need no helper volume.
      while (history.canUndo) expect(history.undo()).toBe(true);
      expect(pane.painted()).toBe(0);
      while (history.canRedo) expect(history.redo()).toBe(true);
      expect(pane.painted()).toBe(refined);
      expect(held()).toEqual(before);
    }
  );

  it.each(names)('%s adds one step to history for one use', async (tool) => {
    const pane = await mountMask(name, mount);
    await uses[tool](pane);

    expect(history.undo()).toBe(true);
    expect(pane.painted()).toBe(0);
    expect(history.canUndo).toBe(false);
  });

  it.each(names.filter((tool) => tool !== 'ClickSegment'))(
    '%s leaves nothing after an error, a new run and a change of the target',
    async (toolName) => {
      const pane = await mountMask(name, mount);
      const before = held();

      computeSeedVolume.mockRejectedValueOnce(new Error('device lost'));
      await expect(uses[toolName](pane)).rejects.toThrow('device lost');
      expect(held()).toEqual(before);
      expect(history.canUndo).toBe(false);

      // A run that a refinement replaces still ends before its volumes go.
      const tool = await uses[toolName](pane);
      const count = pane.painted();
      const jobs = [];
      computeSeedVolume.mockImplementation(
        (volume) =>
          new Promise((resolve) => {
            jobs.push(() => {
              expect(cache.getVolume(volume.volumeId)).toBe(volume);
              resolve();
            });
          })
      );
      tool.refresh();
      await wait(0);
      tool.refresh();
      await wait(0);
      expect(jobs.length).toBe(2);
      jobs[0]();
      await wait(0);
      jobs[1]();
      await wait();
      expect(pane.painted()).toBe(count);
      expect(held()).toEqual(before);

      // The user picks another segment while the job runs.
      tool.refresh();
      await wait(0);
      segmentation.segmentIndex.setActiveSegmentIndex('mask', 2);
      jobs[2]();
      await wait();
      expect(pane.painted()).toBe(count);
      expect(held()).toEqual(before);
    }
  );

  it('a hover leaves nothing, also where the tools refuse a click', async () => {
    const pane = await mountMask(name, mount);
    const before = held();
    const corner = [1, 1, CENTER[2]];
    const plus = activate(new RegionSegmentPlusTool());
    const click = activate(new ClickSegmentTool());

    for (const world of [CENTER, corner, CENTER]) {
      plus.onMouseStable(world, pane.viewport.element);
      expect(held()).toEqual(before);
      await click.runHoverProbe(pane.event(world));
      await wait();
      expect(held()).toEqual(before);
    }
    expect(history.canUndo).toBe(false);
  });

  it('a hover knows the region that the hover before it confirmed', async () => {
    const pane = await mountMask(name, mount);
    const click = activate(new ClickSegmentTool());
    const dryRun = jest.spyOn(click, 'runConfinementDryRun');

    await click.runHoverProbe(pane.event());
    await wait();
    expect(click.confirmedRegion).not.toBeNull();
    await click.runHoverProbe(pane.event([CENTER[0] + 1, ...CENTER.slice(1)]));
    expect(dryRun).toHaveBeenCalledTimes(1);
  });

  it('a view that the tools do not support leaves nothing', async () => {
    const pane = await mountMask(name, mount);
    const before = held();
    const tool = activate(new RegionSegmentTool());
    jest.spyOn(tool, '_isOrthogonalView').mockReturnValue(false);

    await expect(tool.preMouseDownCallback(pane.event())).rejects.toThrow(
      'Oblique'
    );
    expect(held()).toEqual(before);
  });

  it('many runs evict no image of the application', async () => {
    const pane = await mountMask(name, mount);
    for (const id of series('other', 3)) {
      await imageLoader.loadAndCacheImage(id);
    }
    const before = held();
    // Room for one run at a time: a copy of the region and its labels.
    cache.setMaxCacheSize(before.bytes + SIZE * SIZE * DEPTH * 5 + 100);

    const tool = await uses.RegionSegment(pane);
    for (let n = 0; n < 5; n++) {
      tool.expand();
      await wait();
    }
    expect(computeSeedVolume).toHaveBeenCalledTimes(6);
    expect(held()).toEqual(before);
  });
});

describe('RegionSegmentPlus on a single image', () => {
  // An empty slice behind the image would be a part of the neighborhood of the
  // pointer. Its zeros made the structure seem to have every value there is.
  it.each(Object.keys(BARS))(
    'takes the bar and nothing else: %s',
    async (name) => {
      const pane = await mountMask(name);
      const tool = activate(new RegionSegmentPlusTool());

      tool.onMouseStable(CENTER, pane.viewport.element);
      expect(pane.viewport.element.style.cursor).toBe('copy');
      const { positiveSeedIndices, negativeSeedIndices } =
        tool.hover.options.seeds;
      expect(positiveSeedIndices.size).toBe(7 * 18);
      for (const index of positiveSeedIndices)
        expect(isInBar(index % SIZE, Math.floor(index / SIZE))).toBe(true);
      for (const index of negativeSeedIndices)
        expect(index).toBeLessThan(SIZE * SIZE);

      expect(await tool.preMouseDownCallback(pane.event())).toBe(true);
      expect(pane.painted()).toBe(7 * 18);
    }
  );

  it('does not offer a structure that has too few pixels for a run', async () => {
    const pane = await mountMask('unevenBright');
    const tool = activate(new RegionSegmentPlusTool());
    const image = cache.getImage(pane.imageIds[CENTER[2]]);

    image.voxelManager.getScalarData().fill(1000);
    for (const x of [11, 12, 13])
      for (const y of [11, 12, 13]) image.voxelManager.setAtIJK(x, y, 0, 1200);
    tool.onMouseStable(CENTER, pane.viewport.element);
    expect(pane.viewport.element.style.cursor).toBe('not-allowed');
  });
});

describe('the volume over a single image', () => {
  it('stays until its last holder ends, and gives the image back', async () => {
    const [imageId] = series('uneven');
    await imageLoader.loadAndCacheImage(imageId);
    const before = held();

    const first = holdSliceVolumes([imageId]);
    const [volume] = cache.getVolumes();
    const second = holdSliceVolumes([imageId]);
    expect(cache.getVolumes()).toEqual([volume]);
    expect(volume.dimensions).toEqual([SIZE, SIZE, 1]);
    expect(volume.voxelManager.getAtIndex(0)).toBe(-1000);
    expect(volume.dataType).toBe('Int16Array');
    expect(held().bytes).toBe(before.bytes);
    expect(cache.isImageEvictable(imageId)).toBe(false);

    first();
    first();
    expect(cache.getVolumes()).toEqual([volume]);
    second();
    expect(held()).toEqual(before);
    expect(cache.isImageEvictable(imageId)).toBe(true);
  });

  it('is made again when the cache was purged under a holder', async () => {
    const [imageId] = series('uneven');
    await imageLoader.loadAndCacheImage(imageId);
    const stale = holdSliceVolumes([imageId]);
    const [purged] = cache.getVolumes();
    cache.purgeVolumeCache();

    const release = holdSliceVolumes([imageId]);
    const [volume] = cache.getVolumes();
    expect(volume).not.toBe(purged);
    stale();
    expect(cache.getVolumes()).toEqual([volume]);
    expect(volume.voxelManager.getAtIndex(0)).toBe(-1000);
    release();
    expect(held().images).toEqual([imageId]);
    expect(held().volumes).toEqual([]);
  });

  it('leaves nothing when one of several cannot be made', async () => {
    const [imageId] = series('uneven');
    await imageLoader.loadAndCacheImage(imageId);
    const before = held();

    expect(() => holdSliceVolumes([imageId, 'unknown:image'])).toThrow();
    expect(held()).toEqual(before);

    jest.spyOn(cache, 'putVolumeSync').mockImplementationOnce(() => {
      throw new Error('not cached');
    });
    expect(() => holdSliceVolumes([imageId])).toThrow('not cached');
    expect(held()).toEqual(before);
  });
});
