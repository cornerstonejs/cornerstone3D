import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import {
  BlendModes,
  Events,
  MetadataModules,
  OrientationAxis,
} from '../src/enums';
import * as metaData from '../src/metaData';
import cache from '../src/cache/cache';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import eventTarget from '../src/eventTarget';
import { createAndCacheLocalImage } from '../src/loaders/imageLoader';
import VoxelManager from '../src/utilities/VoxelManager';
import { setTextureMode } from '../src/init';
import * as setDefaultVolumeVOIModule from '../src/RenderingEngine/helpers/setDefaultVolumeVOI';
import { PLANAR_LOADING_UPDATE_MS } from '../src/RenderingEngine/Viewports/Planar/planarLoadingUpdates';
import { PlanarSliceSampler } from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';
import PlanarViewport from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { displaySetRegistry } from '@cornerstonejs/metadata';

/**
 * A dimension group for each viewport (#103): two planar viewports of one
 * dynamic volume show their own dimension group, and a viewport that has
 * none of its own follows `volume.dimensionGroupNumber`.
 */

const DIMENSION_GROUPS = 20;
const SLICES = 4;
const SIZE = 4;
const FRAME_OF_REFERENCE = 'dimension-group-frame';
const volumeId = 'cornerstoneStreamingDynamicImageVolume:dimension-groups';
const displaySetId = 'dimension-groups';
const engineId = 'dimension-group-engine';

/** The image ids of each dimension group, from group 1. */
const imageIdGroups = Array.from({ length: DIMENSION_GROUPS }, (_, group) =>
  Array.from({ length: SLICES }, (_, z) => `dimensionGroup:${group + 1}:${z}`)
);
const imageIds = imageIdGroups.flat();

/** The value of every pixel of the image of a group at a slice. */
const pixelValue = (dimensionGroupNumber, z) => dimensionGroupNumber * 100 + z;

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

/** Lets the time of an update pass, and that of the frame which draws it. */
const waitForUpdate = () =>
  jest.advanceTimersByTimeAsync(PLANAR_LOADING_UPDATE_MS + 40);

function imagePlaneProvider(type, imageId) {
  const [scheme, , z] = String(imageId).split(':');

  if (scheme !== 'dimensionGroup' || type !== MetadataModules.IMAGE_PLANE) {
    return;
  }

  return {
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    rowCosines: [1, 0, 0],
    columnCosines: [0, 1, 0],
    imagePositionPatient: [0, 0, Number(z)],
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    rows: SIZE,
    columns: SIZE,
    frameOfReferenceUID: FRAME_OF_REFERENCE,
  };
}

/** Caches the images of every group and a loaded dynamic volume of them. */
function createDynamicVolume() {
  imageIdGroups.forEach((groupImageIds, group) =>
    groupImageIds.forEach((imageId, z) =>
      createAndCacheLocalImage(imageId, {
        scalarData: new Float32Array(SIZE * SIZE).fill(
          pixelValue(group + 1, z)
        ),
        dimensions: [SIZE, SIZE],
        spacing: [1, 1],
        origin: [0, 0, z],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        frameOfReferenceUID: FRAME_OF_REFERENCE,
      })
    )
  );

  const dimensions = [SIZE, SIZE, SLICES];
  const volume = new StreamingDynamicImageVolume(
    {
      volumeId,
      metadata: {
        FrameOfReferenceUID: FRAME_OF_REFERENCE,
        Modality: 'PT',
      },
      dimensions,
      spacing: [1, 1, 1],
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
        dataType: 'Float32Array',
      }),
      numberOfComponents: 1,
      dataType: 'Float32Array',
    },
    {
      imageIds,
      loadStatus: {
        loaded: true,
        loading: false,
        cancelled: false,
        cachedFrames: [],
        callbacks: [],
      },
    }
  );

  volume.load = jest.fn();
  cache.putVolumeSync(volumeId, volume);

  return volume;
}

/**
 * Gives the element of a viewport the size of its canvas, which the test
 * environment does not lay out, and draws it, as an engine does.
 */
function drawCpuFrame(viewport) {
  Object.defineProperty(viewport.element, 'clientWidth', { value: 200 });
  Object.defineProperty(viewport.element, 'clientHeight', { value: 100 });
  Object.defineProperty(viewport.element, 'getBoundingClientRect', {
    value: () => ({ width: 200, height: 100 }),
  });
  viewport.resize();
  viewport.render();
}

/** The backends of the sampled slice of a volume. */
const backends = [
  ['the GPU backend', {}, () => undefined],
  ['the CPU backend', { renderBackend: 'cpu' }, drawCpuFrame],
];

describe.each(backends)(
  'Planar viewports of one dynamic volume on %s',
  (_, backendOptions, drawFirstFrame) => {
    let volume;
    let viewports;
    let renderers;
    let samples;
    let samplerViewports;

    /** Makes a planar viewport of the engine of the tests. */
    function createViewport(id) {
      const actors = [];
      const camera = vtkCamera.newInstance();
      const renderer = {
        getActiveCamera: jest.fn(() => camera),
        addActor: jest.fn((actor) => actors.push(actor)),
        removeActor: jest.fn((actor) =>
          actors.splice(actors.indexOf(actor), 1)
        ),
        getActors: jest.fn(() => actors),
        resetCameraClippingRange: jest.fn(),
        computeVisiblePropBounds: () => [1, -1, 1, -1, 1, -1],
        getViewProps: () => actors,
      };

      renderers.set(id, renderer);

      const viewport = new PlanarViewport({
        id,
        element: document.createElement('div'),
        renderingEngineId: engineId,
        canvas: document.createElement('canvas'),
        sWidth: 200,
        sHeight: 100,
        defaultOptions: {},
      });

      jest
        .spyOn(viewport.dataProvider, 'load')
        .mockImplementation(async (loadedId, options) => ({
          id: loadedId,
          type: 'image',
          imageIds,
          imageVolume: volume,
          renderMode: options.renderMode,
          volumeId,
        }));
      viewports.push(viewport);

      return viewport;
    }

    /**
     * Mounts the dynamic display set on a viewport and draws it. The samplers
     * that sample while it mounts are those of the viewport.
     */
    async function mount(viewport, options = {}) {
      const before = samples.length;

      await viewport.setDisplaySets({
        displaySetId,
        options: {
          orientation: OrientationAxis.AXIAL,
          textureMode: 'auto',
          ...backendOptions,
          ...options,
        },
      });
      await flush();
      drawFirstFrame(viewport);
      await waitForUpdate();
      samples
        .slice(before)
        .forEach(({ sampler }) => samplerViewports.set(sampler, viewport));
    }

    /**
     * The value of the pixels of the last slice that a viewport sampled: its
     * dimension group times 100 plus its slice.
     */
    async function drawnValue(viewport) {
      viewport.render();
      await waitForUpdate();
      await waitForUpdate();

      const { slice } =
        samples
          .filter(
            (entry) =>
              entry.slice && samplerViewports.get(entry.sampler) === viewport
          )
          .at(-1) ?? {};

      return slice?.pixelData[Math.floor(slice.pixelData.length / 2)];
    }

    /** The dimension group whose pixels a viewport draws. */
    async function drawnDimensionGroup(viewport) {
      return Math.floor((await drawnValue(viewport)) / 100);
    }

    beforeEach(() => {
      jest.useFakeTimers();
      viewports = [];
      renderers = new Map();
      samples = [];
      samplerViewports = new Map();
      renderingEngineCache.set({
        id: engineId,
        getRenderer: jest.fn((id) => renderers.get(id)),
        getViewports: jest.fn(() => viewports),
        renderViewport: jest.fn(),
        renderViewports: jest.fn(),
      });
      metaData.addProvider(imagePlaneProvider, 10000);
      displaySetRegistry.add(displaySetId, { imageIds, volumeId });
      volume = createDynamicVolume();
      jest
        .spyOn(setDefaultVolumeVOIModule, 'getDefaultVolumeVOISync')
        .mockReturnValue({ voiRange: { lower: 0, upper: 2100 } });

      const sample = PlanarSliceSampler.prototype.sample;

      jest
        .spyOn(PlanarSliceSampler.prototype, 'sample')
        .mockImplementation(function (...args) {
          const slice = sample.apply(this, args);

          samples.push({ sampler: this, slice });

          return slice;
        });
    });

    afterEach(() => {
      viewports.forEach((viewport) => viewport.destroy());
      renderingEngineCache.delete(engineId);
      setTextureMode('3d');
      metaData.removeProvider(imagePlaneProvider);
      displaySetRegistry.clear();
      cache.purgeCache();
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    it('computes the slab of the dimension group that each viewport shows, on the CPU', async () => {
      const first = createViewport('dimension-group-slab-first');
      const second = createViewport('dimension-group-slab-second');

      await mount(first);
      await mount(second);
      first.setViewReference({
        ...first.getViewReference(),
        dimensionGroupNumber: 3,
      });
      second.setViewReference({
        ...second.getViewReference(),
        dimensionGroupNumber: 17,
      });

      const plain = await drawnValue(first);

      [first, second].forEach((viewport) =>
        viewport.setDisplaySetAppearance(displaySetId, {
          slabThickness: 4,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        })
      );
      await flush();

      const firstSlab = await drawnValue(first);
      const secondSlab = await drawnValue(second);

      [first, second].forEach((viewport) => {
        expect(viewport.getRenderPlan()[0]).toMatchObject({
          reslice: 'gather',
          slab: 4,
        });
        expect(viewport.getRenderPlan()[0].reason).not.toBe('slab');
      });
      expect(Math.floor(plain / 100)).toBe(3);
      expect(Math.floor(firstSlab / 100)).toBe(3);
      expect(Math.floor(secondSlab / 100)).toBe(17);
      expect(firstSlab % 100).toBe(SLICES - 1);
      expect(firstSlab % 100).toBeGreaterThan(plain % 100);
      expect(volume.dimensionGroupNumber).toBe(1);
    });

    it('draws and references the dimension group of each viewport, and the volume moves only a viewport without one', async () => {
      const first = createViewport('dimension-group-first');
      const second = createViewport('dimension-group-second');
      const third = createViewport('dimension-group-third');

      await mount(first);
      await mount(second);
      await mount(third);

      first.setViewReference({ dimensionGroupNumber: 1 });
      second.setViewReference({
        ...second.getViewReference(),
        dimensionGroupNumber: 20,
      });

      expect(volume.dimensionGroupNumber).toBe(1);
      expect(first.getViewState().dimensionGroupNumber).toBe(1);
      expect(second.getViewState().dimensionGroupNumber).toBe(20);
      expect(third.getViewState().dimensionGroupNumber).toBeUndefined();
      expect(first.getViewReference().dimensionGroupNumber).toBe(1);
      expect(second.getViewReference().dimensionGroupNumber).toBe(20);
      expect(third.getViewReference().dimensionGroupNumber).toBe(1);
      expect(await drawnDimensionGroup(first)).toBe(1);
      expect(await drawnDimensionGroup(second)).toBe(20);
      expect(await drawnDimensionGroup(third)).toBe(1);
      expect(await drawnValue(first)).not.toBe(await drawnValue(second));

      volume.dimensionGroupNumber = 7;

      expect(first.getViewReference().dimensionGroupNumber).toBe(1);
      expect(second.getViewReference().dimensionGroupNumber).toBe(20);
      expect(third.getViewReference().dimensionGroupNumber).toBe(7);
      expect(await drawnDimensionGroup(first)).toBe(1);
      expect(await drawnDimensionGroup(second)).toBe(20);
      expect(await drawnDimensionGroup(third)).toBe(7);

      first.setViewState({ dimensionGroupNumber: undefined });

      expect(first.getViewState().dimensionGroupNumber).toBeUndefined();
      expect(first.getViewReference().dimensionGroupNumber).toBe(7);
      expect(await drawnDimensionGroup(first)).toBe(7);

      volume.dimensionGroupNumber = 3;

      expect(first.getViewReference().dimensionGroupNumber).toBe(3);
      expect(second.getViewReference().dimensionGroupNumber).toBe(20);
      expect(await drawnDimensionGroup(first)).toBe(3);
      expect(await drawnDimensionGroup(second)).toBe(20);
    });

    it('checks a reference against the dimension group of the viewport', async () => {
      const first = createViewport('dimension-group-viewable-first');
      const second = createViewport('dimension-group-viewable-second');

      await mount(first);
      await mount(second);
      second.setViewReference({ dimensionGroupNumber: 20 });

      const firstReference = first.getViewReference();
      const secondReference = second.getViewReference();

      expect(first.isReferenceViewable(firstReference)).toBe(true);
      expect(first.isReferenceViewable(secondReference)).toBe(false);
      expect(second.isReferenceViewable(secondReference)).toBe(true);
      expect(second.isReferenceViewable(firstReference)).toBe(false);
      expect(
        first.isReferenceViewable(secondReference, { withNavigation: true })
      ).toBe(true);
    });

    it('ignores a dimension group that the volume does not have', async () => {
      const viewport = createViewport('dimension-group-out-of-range');

      await mount(viewport);
      viewport.setViewReference({ dimensionGroupNumber: 5 });
      viewport.setViewReference({ dimensionGroupNumber: 21 });
      viewport.setViewReference({ dimensionGroupNumber: 0 });
      viewport.setViewReference({ dimensionGroupNumber: 2.5 });

      expect(viewport.getViewState().dimensionGroupNumber).toBe(5);
      expect(volume.dimensionGroupNumber).toBe(1);
      expect(await drawnDimensionGroup(viewport)).toBe(5);
    });

    it('fires VIEWPORT_DIMENSION_GROUP_CHANGED for its own dimension group and for the volume while it has none', async () => {
      const viewport = createViewport('dimension-group-events');
      const onElement = [];
      const onTarget = [];
      const onTargetListener = (evt) => onTarget.push(evt.detail);

      await mount(viewport);
      viewport.element.addEventListener(
        Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
        (evt) => onElement.push(evt.detail)
      );
      eventTarget.addEventListener(
        Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
        onTargetListener
      );

      try {
        viewport.setViewReference({ dimensionGroupNumber: 4 });
        viewport.setViewReference({ dimensionGroupNumber: 4 });
        volume.dimensionGroupNumber = 9;
        viewport.resetViewState();
        volume.dimensionGroupNumber = 10;
      } finally {
        eventTarget.removeEventListener(
          Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
          onTargetListener
        );
      }

      expect(
        onElement.map(({ dimensionGroupNumber, followsVolume }) => [
          dimensionGroupNumber,
          followsVolume,
        ])
      ).toEqual([
        [4, false],
        [9, true],
        [10, true],
      ]);
      expect(onTarget).toEqual(onElement);
      expect(onElement[0]).toEqual({
        element: viewport.element,
        viewportId: viewport.id,
        renderingEngineId: engineId,
        volumeId,
        dimensionGroupNumber: 4,
        numDimensionGroups: DIMENSION_GROUPS,
        followsVolume: false,
      });
    });

    it('keeps its dimension group on a reset for a resize, and drops it on a reset', async () => {
      const viewport = createViewport('dimension-group-reset');

      await mount(viewport);
      viewport.setViewReference({ dimensionGroupNumber: 12 });
      viewport.resetViewStateForResize();

      expect(viewport.getViewState().dimensionGroupNumber).toBe(12);

      viewport.resetViewState({ resetDimensionGroup: false });

      expect(viewport.getViewState().dimensionGroupNumber).toBe(12);

      viewport.resetViewState();

      expect(viewport.getViewState().dimensionGroupNumber).toBeUndefined();
      expect(viewport.getViewReference().dimensionGroupNumber).toBe(1);
    });

    it('resets one pane to the volume group, leaving a peer on group 20', async () => {
      const left = createViewport('dimension-group-reset-left');
      const right = createViewport('dimension-group-reset-right');
      await mount(left);
      await mount(right);
      left.setViewReference({ dimensionGroupNumber: 10 });
      right.setViewReference({ dimensionGroupNumber: 20 });
      expect(await drawnDimensionGroup(left)).toBe(10);
      left.reset();
      expect(left.getViewState().dimensionGroupNumber).toBeUndefined();
      expect(await drawnDimensionGroup(left)).toBe(volume.dimensionGroupNumber);
      expect(await drawnDimensionGroup(right)).toBe(20);
    });

    it('mounts at the dimension group of its initialViewReference', async () => {
      const viewport = createViewport('dimension-group-initial');

      await mount(viewport, {
        initialViewReference: { dimensionGroupNumber: 15 },
      });

      expect(volume.dimensionGroupNumber).toBe(1);
      expect(viewport.getViewState().dimensionGroupNumber).toBe(15);
      expect(viewport.getViewReference().dimensionGroupNumber).toBe(15);
      expect(await drawnDimensionGroup(viewport)).toBe(15);
    });
  }
);
