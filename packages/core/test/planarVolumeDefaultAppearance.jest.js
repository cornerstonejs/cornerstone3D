import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  jest,
} from '@jest/globals';
import {
  cache,
  displaySetRegistry,
  eventTarget,
  imageLoader,
  init,
  metaData,
  setRenderBackend,
  utilities,
  volumeLoader,
  Enums,
} from '../src';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import VoxelManager from '../src/utilities/VoxelManager';
import { PlanarCpuSliceCanvas } from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceCanvas';
import {
  getCanonicalMiddleImageId,
  getPlanarVolumeDefaults,
  watchPlanarVolumeDefaults,
} from '../src/RenderingEngine/Viewports/Planar/planarVolumeDefaultAppearance';
import { createPlanarViewportOnStandInEngine } from './utils/planarViewportOnStandInEngine';

/**
 * Ticket #96, one rule for the window of a planar viewport: a pane drawn
 * from its images keeps the window, the invert and the VOI LUT function of
 * each image; a pane drawn from its volume takes them once from the
 * canonical middle image of the volume, for every slice, plane and
 * dimension group; the move from the images to the volume copies nothing
 * into the overrides.
 */

const { Events, OrientationAxis, VOILUTFunctionType } = Enums;
const SIZE = 8;
const series = new Map();
const heldImages = new Map();

/**
 * The window widths of the 30-image MR of the rendering audit (row 12) at
 * images 1, 16 and 30 (indices 0, 15 and 29), each window from 0 to its
 * width less one; the widths between grow in even steps.
 */
function auditWidth(index) {
  if (index <= 15) {
    return Math.round(1048 + ((5411 - 1048) * index) / 15);
  }

  return Math.round(5411 + ((8345 - 5411) * (index - 15)) / 14);
}

/** The window of a width, from 0 to the width less one. */
function windowOfWidth(width) {
  return { windowCenter: width / 2, windowWidth: width };
}

/**
 * Registers a series of `count` images of 8 by 8 pixels, one every 2 mm
 * along z, in its own frame of reference, and gives its image ids in the
 * order of their positions. `windowOf(index)` gives the window in the file
 * of each image (none when it gives nothing), `maxOf(index)` the highest
 * pixel value of each image (its lowest is 0), `group` the dimension group
 * of each image of a 4D series.
 */
function registerSeries(
  name,
  {
    count,
    modality = 'MR',
    photometricInterpretation = 'MONOCHROME2',
    voiLUTFunction,
    windowOf = () => undefined,
    maxOf = (index) => 1000 + index,
    groups = 1,
    suv = false,
  }
) {
  const imageIds = [];

  for (let group = 1; group <= groups; group++) {
    for (let index = 0; index < count; index++) {
      imageIds.push(`windowRule:${name}:${group}:${index}`);
    }
  }

  series.set(name, {
    modality,
    photometricInterpretation,
    voiLUTFunction,
    windowOf,
    maxOf,
    groups,
    suv,
  });

  return imageIds;
}

function parseImageId(imageId) {
  const [scheme, name, group, index] = String(imageId).split(':');

  if (scheme !== 'windowRule' || !series.has(name)) {
    return;
  }

  return {
    info: series.get(name),
    group: Number(group),
    index: Number(index),
  };
}

function windowRuleMetaData(type, imageId) {
  const parsed = parseImageId(imageId);

  if (!parsed) {
    return;
  }

  const { info, group, index } = parsed;
  const window = info.windowOf(index, group);

  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: SIZE,
        columns: SIZE,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, index * 2],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        frameOfReferenceUID: 'windowRuleFrame',
      };
    case 'imagePixelModule':
      return {
        photometricInterpretation: info.photometricInterpretation,
        rows: SIZE,
        columns: SIZE,
        samplesPerPixel: 1,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        pixelRepresentation: 0,
      };
    case 'generalSeriesModule':
      return { modality: info.modality, seriesInstanceUID: imageId };
    case 'voiLutModule':
      return {
        windowCenter: window?.windowCenter,
        windowWidth: window?.windowWidth,
        voiLUTFunction: info.voiLUTFunction,
      };
    case 'modalityLutModule':
      return { rescaleSlope: 1, rescaleIntercept: 0 };
    case 'scalingModule':
      return info.suv ? { suvbw: 1 } : info.scaling;
    case 'TemporalPositionIdentifier':
      return info.groups > 1 ? group : undefined;
    default:
      return;
  }
}

/**
 * The image loader of the series: an image whose pixels run from 0 to the
 * highest value of the image, with the window of its file. An image that a
 * test holds (`holdImage`) loads when the test lets it go.
 */
function windowRuleLoader(imageId) {
  const { info, group, index } = parseImageId(imageId);
  const highest = info.maxOf(index, group);
  const window = info.windowOf(index, group);
  const scalarData = new Uint16Array(SIZE * SIZE).map((_, pixel) =>
    Math.round((highest * pixel) / (SIZE * SIZE - 1))
  );
  const voxelManager = utilities.VoxelManager.createImageVoxelManager({
    height: SIZE,
    width: SIZE,
    numberOfComponents: 1,
    scalarData,
  });
  const image = {
    imageId,
    rows: SIZE,
    columns: SIZE,
    width: SIZE,
    height: SIZE,
    intercept: 0,
    slope: 1,
    voxelManager,
    getPixelData: () => voxelManager.getScalarData(),
    minPixelValue: 0,
    maxPixelValue: highest,
    windowCenter: window?.windowCenter,
    windowWidth: window?.windowWidth,
    voiLUTFunction: info.voiLUTFunction,
    invert: info.photometricInterpretation === 'MONOCHROME1',
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    sizeInBytes: scalarData.byteLength,
    color: false,
    numberOfComponents: 1,
    dataType: 'Uint16Array',
    photometricInterpretation: info.photometricInterpretation,
  };
  const held = heldImages.get(imageId);

  return {
    promise: held ? held.promise.then(() => image) : Promise.resolve(image),
  };
}

/** Holds the load of an image until the returned function lets it go. */
function holdImage(imageId) {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });

  heldImages.set(imageId, { promise });

  return () => {
    heldImages.delete(imageId);
    release();
  };
}

function setSize(element, width, height) {
  Object.defineProperty(element, 'offsetWidth', { value: width });
  Object.defineProperty(element, 'offsetHeight', { value: height });
  Object.defineProperty(element, 'clientWidth', { value: width });
  Object.defineProperty(element, 'clientHeight', { value: height });
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({ width, height }),
  });
}

async function waitFor(check, timeout = 4000) {
  const start = Date.now();

  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error('waitFor timed out');
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** The window that a display set shows, rounded, as [lower, upper]. */
function shownWindow(viewport, displaySetId) {
  const range =
    viewport.getEffectiveDisplaySetAppearance(displaySetId)?.voiRange;

  return range && [Math.round(range.lower), Math.round(range.upper)];
}

/** The window of an image of the audit MR, as [lower, upper]. */
function auditWindow(index) {
  return [0, auditWidth(index) - 1];
}

describe('One rule for the window of a planar viewport (#96)', () => {
  let renderingEngine;
  let viewport;
  let appearanceEvents;

  beforeAll(() => {
    window.devicePixelRatio = 1;
    init({});
  });

  afterEach(() => {
    renderingEngine?.destroy();
    renderingEngine = undefined;
    jest.restoreAllMocks();
    heldImages.clear();
    series.clear();
    setRenderBackend('auto');
    cache.purgeCache();
    displaySetRegistry.clear();
    metaData.removeAllProviders();
    imageLoader.unregisterAllImageLoaders();
  });

  /** A planar viewport of 64 by 64 pixels on the CPU. */
  function createViewport(name) {
    setRenderBackend('cpu');
    imageLoader.registerImageLoader('windowRule', windowRuleLoader);
    metaData.addProvider(windowRuleMetaData, 20000);

    const element = document.createElement('div');

    document.body.appendChild(element);
    setSize(element, 64, 64);
    ({ renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      name
    ));
    appearanceEvents = [];
    element.addEventListener(Events.DISPLAY_SET_APPEARANCE_CHANGED, (evt) =>
      appearanceEvents.push(evt.detail)
    );

    return viewport;
  }

  /**
   * Registers a display set of the image ids with a streaming volume of
   * them, and mounts it with the options.
   */
  async function mount(name, imageIds, options = {}) {
    const volumeId = `cornerstoneStreamingImageVolume:${name}`;

    await volumeLoader.createAndCacheVolume(volumeId, { imageIds });
    displaySetRegistry.add(name, { imageIds, volumeId });
    await viewport.setDisplaySets({ displaySetId: name, options });
    viewport.render();
  }

  async function showImage(index) {
    await viewport.setImageIdIndex(index);
    viewport.render();
  }

  /** The windows that images 1, 16 and 30 (indices 0, 15, 29) show. */
  async function windowsAt(displaySetId, indices = [0, 15, 29]) {
    const windows = [];

    for (const index of indices) {
      await showImage(index);
      windows.push(shownWindow(viewport, displaySetId));
    }

    return windows;
  }

  function registerAuditMr(name, options = {}) {
    return registerSeries(name, {
      count: 30,
      windowOf: (index) => windowOfWidth(auditWidth(index)),
      maxOf: (index) => auditWidth(index) + 100,
      ...options,
    });
  }

  it('keeps unknown VOI function warnings in both the image and the reconstructed plane', async () => {
    createViewport('unknownVOI');
    const ids = registerSeries('unknownVOI', {
      count: 5,
      windowOf: () => windowOfWidth(200),
      voiLUTFunction: 'OTHER',
    });
    await mount('unknownVOI', ids);
    function warnings() {
      viewport.render();
      return viewport
        .collectFidelityLines()
        .flatMap((line) => line.issues ?? [])
        .map((i) => i.code);
    }
    expect(warnings()).toContain('unknownVOILUTFunction');
    await viewport.ensureVolume();
    expect(warnings()).toContain('unknownVOILUTFunction');
  });

  it.each([
    Events.IMAGE_VOLUME_MODIFIED,
    Events.IMAGE_VOLUME_LOADING_COMPLETED,
  ])(
    'revises a provisional middle frame window on %s without starting another load',
    async (type) => {
      createViewport('progressive');
      const ids = registerSeries('progressive', { count: 3 });
      const volumeId = 'cornerstoneStreamingImageVolume:progressive';
      const volume = await volumeLoader.createAndCacheVolume(volumeId, {
        imageIds: ids,
      });
      const image = await imageLoader.loadAndCacheImage(ids[1]);
      const quality = jest
        .spyOn(volume, 'getImageQuality')
        .mockReturnValue(Enums.ImageQualityStatus.SUBRESOLUTION);
      const range = jest
        .spyOn(image.voxelManager, 'getMinMax')
        .mockReturnValue({ min: 1, max: 50 });
      const defaults = getPlanarVolumeDefaults(volume, false);
      expect(defaults.defaultVOIRange).toEqual({ lower: 1, upper: 50 });
      const rendering = { ...defaults };
      const reapply = jest.fn();
      const stop = watchPlanarVolumeDefaults({
        defaults,
        rendering,
        volumeId,
        imageVolume: volume,
        displaySetId: 'progressive',
        ctx: { viewport: {}, display: { requestRender: jest.fn() } },
        reapply,
      });
      try {
        const send = (kind) =>
          utilities.triggerEvent(eventTarget, kind, { volumeId });
        send(Events.IMAGE_VOLUME_MODIFIED);
        expect(reapply).not.toHaveBeenCalled();
        range.mockReturnValue({ min: 0, max: 800 });
        quality.mockReturnValue(Enums.ImageQualityStatus.FULL_RESOLUTION);
        send(type);
        expect(rendering.defaultVOIRange).toEqual({ lower: 0, upper: 800 });
        send(Events.IMAGE_VOLUME_LOADING_COMPLETED);
        expect(reapply).toHaveBeenCalledTimes(1);
      } finally {
        stop();
      }
    }
  );

  describe('the 30-image MR with a window per image', () => {
    it('shows the window of each image on its images, and the window of the middle image on all images after ensureVolume(), with no override', async () => {
      createViewport('mrEnsure');

      const imageIds = registerAuditMr('mrEnsure');

      await mount('mrEnsure', imageIds, { initialImageIdIndex: 0 });

      expect(await windowsAt('mrEnsure')).toEqual([
        auditWindow(0),
        auditWindow(15),
        auditWindow(29),
      ]);
      expect(viewport.getCurrentMode()).toBe('stack');

      await showImage(0);
      expect(await viewport.ensureVolume()).toBe(true);
      viewport.render();

      expect(viewport.getCurrentMode()).toBe('volume');
      expect(await windowsAt('mrEnsure')).toEqual([
        auditWindow(15),
        auditWindow(15),
        auditWindow(15),
      ]);
      expect(viewport.getDisplaySetAppearance('mrEnsure')).toEqual({});
    });

    it('takes the window of the middle image after a slab on image 30, also after the slab is off, and never the window of image 30', async () => {
      createViewport('mrSlab');

      const imageIds = registerAuditMr('mrSlab');

      await mount('mrSlab', imageIds, { initialImageIdIndex: 29 });
      expect(shownWindow(viewport, 'mrSlab')).toEqual(auditWindow(29));

      viewport.setDisplaySetAppearance({ slabThickness: 6 });
      await waitFor(() => viewport.getCurrentMode() === 'volume');
      viewport.render();

      expect(await windowsAt('mrSlab')).toEqual([
        auditWindow(15),
        auditWindow(15),
        auditWindow(15),
      ]);
      expect(viewport.getDisplaySetAppearance('mrSlab')).toEqual({
        slabThickness: 6,
      });

      viewport.setDisplaySetAppearance({ slabThickness: undefined });
      viewport.render();

      expect(await windowsAt('mrSlab')).toEqual([
        auditWindow(15),
        auditWindow(15),
        auditWindow(15),
      ]);
      expect(viewport.getDisplaySetAppearance('mrSlab')).toEqual({});
    });

    it('takes the window of the middle image after a turn of 1 degree', async () => {
      createViewport('mrTurn');

      const imageIds = registerAuditMr('mrTurn');
      const radians = Math.PI / 180;

      await mount('mrTurn', imageIds, { initialImageIdIndex: 0 });
      viewport.setViewState({
        orientation: {
          viewPlaneNormal: [Math.sin(radians), 0, Math.cos(radians)],
          viewUp: [0, -1, 0],
        },
      });
      await waitFor(() => viewport.getCurrentMode() === 'volume');
      viewport.render();

      expect(shownWindow(viewport, 'mrTurn')).toEqual(auditWindow(15));
      expect(viewport.getDisplaySetAppearance('mrTurn')).toEqual({});
    });

    it('shows the window of the middle image on all images of a direct AXIAL mount', async () => {
      createViewport('mrAxial');

      const imageIds = registerAuditMr('mrAxial');

      await mount('mrAxial', imageIds, {
        orientation: OrientationAxis.AXIAL,
      });

      expect(viewport.getCurrentMode()).toBe('volume');
      expect(await windowsAt('mrAxial')).toEqual([
        auditWindow(15),
        auditWindow(15),
        auditWindow(15),
      ]);
      expect(viewport.getDisplaySetAppearance('mrAxial')).toEqual({});
    });

    it('keeps a window that the user set through ensureVolume(), a slab on and off and a turn, unchanged on every image', async () => {
      createViewport('mrUser');

      const imageIds = registerAuditMr('mrUser');
      const userWindow = { lower: 1000, upper: 3000 };

      await mount('mrUser', imageIds, { initialImageIdIndex: 0 });
      viewport.setDisplaySetAppearance({ voiRange: userWindow });

      expect(await viewport.ensureVolume()).toBe(true);
      viewport.setDisplaySetAppearance({ slabThickness: 6 });
      viewport.setDisplaySetAppearance({ slabThickness: undefined });
      viewport.setOrientation(OrientationAxis.SAGITTAL);
      viewport.setOrientation(OrientationAxis.AXIAL);
      viewport.render();

      expect(await windowsAt('mrUser', [0, 15, 29])).toEqual([
        [1000, 3000],
        [1000, 3000],
        [1000, 3000],
      ]);
      expect(viewport.getDisplaySetAppearance('mrUser')).toEqual({
        voiRange: userWindow,
      });

      viewport.resetDisplaySetAppearance('mrUser');

      expect(shownWindow(viewport, 'mrUser')).toEqual(auditWindow(15));
    });
  });

  describe('the invert and the VOI LUT function of the middle image', () => {
    [
      ['MONOCHROME1', 'MONOCHROME1', undefined],
      ['SIGMOID', 'MONOCHROME2', VOILUTFunctionType.SAMPLED_SIGMOID],
      [
        'MONOCHROME1 SIGMOID',
        'MONOCHROME1',
        VOILUTFunctionType.SAMPLED_SIGMOID,
      ],
    ].forEach(([title, photometricInterpretation, voiLUTFunction], number) => {
      it(`keeps ${title} through ensureVolume(), a slab and a turn, with no override, and draws the slices with it`, async () => {
        const name = `look${number}`;
        const drawSpy = jest.spyOn(PlanarCpuSliceCanvas.prototype, 'draw');

        createViewport(name);

        const imageIds = registerSeries(name, {
          count: 6,
          photometricInterpretation,
          voiLUTFunction,
          windowOf: () => windowOfWidth(400),
        });
        const expected = {
          invert: photometricInterpretation === 'MONOCHROME1',
          voiLUTFunction,
        };
        const shownLook = () => {
          const { invert, voiLUTFunction: shownFunction } =
            viewport.getEffectiveDisplaySetAppearance(name);

          return { invert, voiLUTFunction: shownFunction };
        };

        await mount(name, imageIds, { initialImageIdIndex: 2 });
        expect(shownLook()).toEqual(expected);

        expect(await viewport.ensureVolume()).toBe(true);
        expect(shownLook()).toEqual(expected);
        expect(viewport.getDefaultInvert(name)).toBe(expected.invert);
        expect(viewport.getDisplaySetAppearance(name)).toEqual({});

        viewport.setDisplaySetAppearance({ slabThickness: 4 });
        expect(shownLook()).toEqual(expected);
        viewport.setDisplaySetAppearance({ slabThickness: undefined });
        viewport.setOrientation(OrientationAxis.SAGITTAL);
        expect(shownLook()).toEqual(expected);
        expect(viewport.getDisplaySetAppearance(name)).toEqual({});

        drawSpy.mockClear();
        viewport.render();
        await frame();

        const drawn = drawSpy.mock.calls.at(-1)?.[0].appearance;

        expect(drawn?.invert).toBe(expected.invert);
        expect(drawn?.voiLUTFunction).toBe(voiLUTFunction);
      });
    });
  });

  describe('a volume path with no window in the files', () => {
    it('mounts without waiting for the middle image, draws the first slice at once, and settles to the range of the middle image with one default event', async () => {
      const drawSpy = jest.spyOn(PlanarCpuSliceCanvas.prototype, 'draw');

      createViewport('noWindow');

      const imageIds = registerSeries('noWindow', {
        count: 30,
        maxOf: (index) => 100 * (index + 1),
      });
      const middleImageId = imageIds[15];
      const release = holdImage(middleImageId);

      await mount('noWindow', imageIds, {
        orientation: OrientationAxis.AXIAL,
        initialImageIdIndex: 3,
      });
      await waitFor(() =>
        imageIds.every(
          (imageId) => imageId === middleImageId || cache.getImage(imageId)
        )
      );
      await frame();
      viewport.render();

      expect(cache.getImage(middleImageId)).toBeUndefined();
      expect(drawSpy).toHaveBeenCalled();
      expect(viewport.getDefaultVOIRange('noWindow')).toBeDefined();
      expect(viewport.getDefaultVOIRange('noWindow')).not.toEqual({
        lower: 0,
        upper: 1600,
      });

      const defaultEventsBefore = appearanceEvents.filter(
        ({ cause }) => cause === 'default'
      ).length;

      release();
      await waitFor(
        () => viewport.getDefaultVOIRange('noWindow')?.upper === 1600
      );

      const defaultEvents = appearanceEvents
        .filter(({ cause }) => cause === 'default')
        .slice(defaultEventsBefore);

      expect(viewport.getDefaultVOIRange('noWindow')).toEqual({
        lower: 0,
        upper: 1600,
      });
      expect(shownWindow(viewport, 'noWindow')).toEqual([0, 1600]);
      expect(defaultEvents.length).toBe(1);
      expect(defaultEvents[0].changedKeys).toEqual(['voiRange']);
      expect(viewport.getDisplaySetAppearance('noWindow')).toEqual({});
    });

    it('keeps a window that the user set before the middle image arrives, and changes the default for a reset without an event', async () => {
      createViewport('noWindowUser');

      const imageIds = registerSeries('noWindowUser', {
        count: 30,
        maxOf: (index) => 100 * (index + 1),
      });
      const release = holdImage(imageIds[15]);
      const userWindow = { lower: 10, upper: 20 };

      await mount('noWindowUser', imageIds, {
        orientation: OrientationAxis.AXIAL,
      });
      viewport.setDisplaySetAppearance({ voiRange: userWindow });
      await frame();

      const eventsBefore = appearanceEvents.length;

      release();
      await waitFor(
        () => viewport.getDefaultVOIRange('noWindowUser')?.upper === 1600
      );

      expect(shownWindow(viewport, 'noWindowUser')).toEqual([10, 20]);
      expect(appearanceEvents.length).toBe(eventsBefore);

      viewport.resetDisplaySetAppearance('noWindowUser');

      expect(shownWindow(viewport, 'noWindowUser')).toEqual([0, 1600]);
    });
  });

  describe('the canonical middle image', () => {
    it('is the same for a forward and a reversed list of an even count, and so is the window of the volume', async () => {
      createViewport('forward');

      const forward = registerAuditMr('forward');
      const reversed = [...forward].reverse();

      expect(getCanonicalMiddleImageId({ imageIds: forward })).toBe(
        forward[15]
      );
      expect(getCanonicalMiddleImageId({ imageIds: reversed })).toBe(
        forward[15]
      );

      await mount('forward', forward, { orientation: OrientationAxis.AXIAL });

      const forwardWindow = shownWindow(viewport, 'forward');

      renderingEngine.destroy();
      cache.purgeCache();
      createViewport('reversed');
      series.set('reversed', series.get('forward'));
      await mount(
        'reversed',
        reversed.map((imageId) => imageId.replace(':forward:', ':reversed:')),
        { orientation: OrientationAxis.AXIAL }
      );

      expect(forwardWindow).toEqual(auditWindow(15));
      expect(shownWindow(viewport, 'reversed')).toEqual(forwardWindow);
    });

    it('is the middle image of the middle dimension group of a dynamic volume, for even and odd counts of dimension groups', () => {
      metaData.addProvider(windowRuleMetaData, 20000);

      [
        [4, 5, 3, 2],
        [5, 4, 3, 2],
        [2, 3, 2, 1],
      ].forEach(([groups, count, middleGroup, middleIndex]) => {
        const imageIds = registerSeries(`groups${groups}`, { count, groups });

        expect(
          getCanonicalMiddleImageId({
            imageIds: [...imageIds].reverse(),
            isDynamicVolume: () => true,
          })
        ).toBe(`windowRule:groups${groups}:${middleGroup}:${middleIndex}`);
      });
    });
  });

  describe('a dynamic volume', () => {
    /**
     * Caches the images of every dimension group of a series and a loaded
     * dynamic volume of them, as the 4D loader makes it.
     */
    async function createDynamicVolume(name, imageIds, { groups, count, pt }) {
      await Promise.all(
        imageIds.map((imageId) => imageLoader.loadAndCacheImage(imageId))
      );

      const imageIdGroups = Array.from({ length: groups }, (_, group) =>
        imageIds.slice(group * count, (group + 1) * count)
      );
      const dimensions = [SIZE, SIZE, count];
      const volumeId = `cornerstoneStreamingDynamicImageVolume:${name}`;
      const volume = new StreamingDynamicImageVolume(
        {
          volumeId,
          metadata: {
            FrameOfReferenceUID: 'windowRuleFrame',
            Modality: pt ? 'PT' : 'MR',
          },
          dimensions,
          spacing: [1, 1, 2],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          imageIds,
          imageIdGroups,
          splittingTag: 'TemporalPositionIdentifier',
          voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
            dimensions,
            imageIdGroups,
            dimensionGroupNumber: 1,
            numberOfComponents: 1,
            dataType: 'Uint16Array',
          }),
          numberOfComponents: 1,
          dataType: 'Uint16Array',
        },
        {
          imageIds,
          loadStatus: {
            loaded: true,
            loading: false,
            cancelled: false,
            cachedFrames: imageIds.map(() => 3),
            callbacks: [],
          },
        }
      );

      if (pt) {
        volume.isPreScaled = true;
        volume.scaling = { PT: { suvbw: 1 } };
      }

      volume.load = jest.fn();
      cache.putVolumeSync(volumeId, volume);
      jest
        .spyOn(viewport.dataProvider, 'load')
        .mockImplementation(async (id, options) => ({
          id,
          type: 'image',
          imageIds,
          imageVolume: volume,
          renderMode: options.renderMode,
          volumeId,
        }));

      return volume;
    }

    it('takes the provisional window from the dimension group that the pane shows', () => {
      const ranges = { 1: [0, 0], 2: [10, 90] };
      const imageVolume = {
        volumeId: 'provisional',
        imageIds: [],
        isDynamicVolume: () => true,
        numDimensionGroups: 2,
        dimensionGroupNumber: 1,
        getDimensionGroupImageIds: () => [],
        voxelManager: {
          getRange: () => ranges[1],
          getDimensionGroupVoxelManager: (group) => ({
            getRange: () => ranges[group],
          }),
        },
      };
      const rendering = {};
      const reapply = jest.fn();
      const stop = watchPlanarVolumeDefaults({
        ctx: {
          viewport: { getViewState: () => ({ dimensionGroupNumber: 2 }) },
          display: {},
        },
        displaySetId: 'provisional',
        volumeId: 'provisional',
        imageVolume,
        defaults: { settled: true, loading: true },
        rendering,
        reapply,
      });

      utilities.triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, {
        volumeId: 'provisional',
      });
      stop();

      expect(rendering.defaultVOIRange).toEqual({ lower: 10, upper: 90 });
      expect(reapply).toHaveBeenCalledTimes(1);
    });

    it('does not label a rescaled dynamic PT with an invalid factor as SUV', async () => {
      const name = 'invalidSUV';
      createViewport(name);
      const imageIds = registerSeries(name, {
        count: 3,
        groups: 2,
        modality: 'PT',
      });
      series.get(name).scaling = { suvbw: NaN };
      const volume = await createDynamicVolume(name, imageIds, {
        groups: 2,
        count: 3,
        pt: true,
      });
      volume.scaling = undefined;
      volume.getLoaderImageOptions(imageIds[0]);
      displaySetRegistry.add(name, { imageIds, volumeId: volume.volumeId });
      await viewport.setDisplaySets({ displaySetId: name });
      expect(utilities.getScalingDescriptor(viewport, volume.volumeId)).toEqual(
        { modality: 'PT', isPreScaled: false }
      );
      series.get(name).scaling = { suvbw: 0.02 };
      // These images are in the cache, and a factor does not change their pixels.
      // The volume is in SUV when all that it asked for are loaded again.
      const [first, second] = imageIds;
      volume.getLoaderImageOptions(second);
      expect(volume.scaling).toBeUndefined();
      cache.removeImageLoadObject(second, { force: true });
      volume.getLoaderImageOptions(second);
      expect(volume.scaling).toBeUndefined();
      cache.removeImageLoadObject(first, { force: true });
      volume.getLoaderImageOptions(first);
      expect(volume.scaling.PT.suvbw).toBe(0.02);
    });

    [
      ['a DCE MR of 4 dimension groups', 4, 5, false],
      ['a DCE MR of 5 dimension groups', 5, 4, false],
      ['a dynamic PT in SUV of 4 dimension groups', 4, 5, true],
      ['a dynamic PT in SUV of 3 dimension groups', 3, 4, true],
    ].forEach(([title, groups, count, pt], number) => {
      it(`shows one window on every slice of every dimension group of ${title}`, async () => {
        const name = `dynamic${number}`;

        createViewport(name);

        const imageIds = registerSeries(name, {
          count,
          groups,
          modality: pt ? 'PT' : 'MR',
          suv: pt,
          windowOf: pt
            ? () => undefined
            : (index, group) => windowOfWidth(1000 * group + 100 * index),
          maxOf: (index, group) => 1000 * group + 100 * index,
        });
        const middleGroup = Math.floor(groups / 2) + 1;
        const middleIndex = Math.floor(count / 2);
        const expected = pt
          ? [0, 5]
          : [0, 1000 * middleGroup + 100 * middleIndex - 1];
        const volume = await createDynamicVolume(name, imageIds, {
          groups,
          count,
          pt,
        });

        displaySetRegistry.add(name, {
          imageIds,
          volumeId: volume.volumeId,
        });
        await viewport.setDisplaySets({
          displaySetId: name,
          options: { orientation: OrientationAxis.AXIAL },
        });
        viewport.render();

        const windows = new Set();

        for (let group = 1; group <= groups; group++) {
          viewport.setViewState({ dimensionGroupNumber: group });

          for (let index = 0; index < count; index++) {
            await showImage(index);
            windows.add(JSON.stringify(shownWindow(viewport, name)));
          }
        }

        expect([...windows]).toEqual([JSON.stringify(expected)]);
        expect(viewport.getDisplaySetAppearance(name)).toEqual({});
      });
    });
  });

  describe('a pane drawn from its images', () => {
    it('keeps a window dragged on a US cine through every frame, and a reset brings back the window of each frame', async () => {
      createViewport('usCine');

      const imageIds = registerSeries('usCine', {
        count: 12,
        modality: 'US',
        windowOf: (index) => windowOfWidth(200 + 10 * index),
      });
      const dragged = { lower: 30, upper: 90 };

      displaySetRegistry.add('usCine', { imageIds });
      await viewport.setDisplaySets({ displaySetId: 'usCine' });
      viewport.render();
      viewport.setDisplaySetAppearance({ voiRange: dragged });

      for (let index = 0; index < imageIds.length; index++) {
        await showImage(index);
        expect(shownWindow(viewport, 'usCine')).toEqual([30, 90]);
      }

      viewport.resetDisplaySetAppearance('usCine');

      for (let index = 0; index < imageIds.length; index++) {
        await showImage(index);
        expect(shownWindow(viewport, 'usCine')).toEqual([
          0,
          200 + 10 * index - 1,
        ]);
      }

      expect(viewport.getCurrentMode()).toBe('stack');
    });

    it('shows the window of each image of a display set of two series while scrolling, and a dragged window on all of them until a reset', async () => {
      createViewport('twoSeries');

      const first = registerSeries('twoSeriesA', {
        count: 3,
        windowOf: (index) => windowOfWidth(300 + 100 * index),
      });
      const second = registerSeries('twoSeriesB', {
        count: 3,
        modality: 'CT',
        windowOf: (index) => windowOfWidth(2000 + 500 * index),
      });
      const imageIds = [...first, ...second];
      const ownWindows = [
        [0, 299],
        [0, 399],
        [0, 499],
        [0, 1999],
        [0, 2499],
        [0, 2999],
      ];

      displaySetRegistry.add('twoSeries', { imageIds });
      await viewport.setDisplaySets({ displaySetId: 'twoSeries' });
      viewport.render();

      expect(await windowsAt('twoSeries', [0, 1, 2, 3, 4, 5])).toEqual(
        ownWindows
      );

      viewport.setDisplaySetAppearance({ voiRange: { lower: 5, upper: 50 } });

      expect(await windowsAt('twoSeries', [0, 1, 2, 3, 4, 5])).toEqual(
        Array(6).fill([5, 50])
      );

      viewport.resetDisplaySetAppearance();

      expect(await windowsAt('twoSeries', [0, 1, 2, 3, 4, 5])).toEqual(
        ownWindows
      );
    });
  });
});
