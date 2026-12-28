import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import {
  Events,
  ImageQualityStatus,
  MetadataModules,
  OrientationAxis,
} from '../src/enums';
import * as metaData from '../src/metaData';
import cache from '../src/cache/cache';
import eventTarget from '../src/eventTarget';
import triggerEvent from '../src/utilities/triggerEvent';
import { setTextureMode } from '../src/init';
import * as sampleVolumeSliceModule from '../src/utilities/sampleVolumeSlice';
import * as setDefaultVolumeVOIModule from '../src/RenderingEngine/helpers/setDefaultVolumeVOI';
import { PLANAR_LOADING_UPDATE_MS } from '../src/RenderingEngine/Viewports/Planar/planarLoadingUpdates';
import PlanarViewport from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { displaySetRegistry } from '@cornerstonejs/metadata';

/**
 * Both WebGL and Canvas should resample a slice only when one of the
 * frames it reads changes. A delivery to an unrelated frame, including
 * a copy from a nearby frame, leaves the current slice unchanged.
 */

const displaySetId = 'streaming-display-set';
const volumeId = 'streaming-volume';
const engineId = 'streaming-deliveries-engine';
const dimensions = [8, 6, 10];
const imageIds = Array.from({ length: dimensions[2] }, (_, i) => `pt:${i}`);

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

/** Lets the time of an update pass, and that of the frame which draws it. */
const waitForUpdate = () =>
  jest.advanceTimersByTimeAsync(PLANAR_LOADING_UPDATE_MS + 40);

/**
 * A volume that loads, whose record of deliveries gives, for a region of one
 * frame, the quality in `quality`.
 */
function createStreamingVolume(quality) {
  const spacing = [1, 1, 2];
  const origin = [0, 0, 0];
  const direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const imageData = vtkImageData.newInstance({ spacing, origin, direction });

  imageData.setDimensions(dimensions);

  return {
    volumeId,
    imageIds,
    dimensions,
    spacing,
    direction,
    origin,
    dataType: 'Float32Array',
    voxelGrid: { dimensions, spacing, direction, origin },
    isDynamicVolume: () => false,
    imageData,
    metadata: { FrameOfReferenceUID: 'streaming-frame' },
    loadStatus: { loaded: false, loading: true },
    framesLoaded: 1,
    load: jest.fn(),
    getVoxelQuality: jest.fn((options) => {
      const region = options?.region;

      if (!region || region[2][0] !== region[2][1]) {
        return {
          status: ImageQualityStatus.FAR_REPLICATE,
          missing: 0,
          grid: { dimensions, spacing, direction, origin },
        };
      }

      const status = quality[region[2][0]];

      return { status, missing: status ? 0 : 48 };
    }),
    voxelManager: {
      numberOfComponents: 1,
      getConstructor: () => Float32Array,
      getRange: () => [0, 10],
    },
  };
}

/**
 * Gives the element of a viewport the size of its canvas, which the test
 * environment does not lay out, and draws its first frame, as an engine does:
 * the CPU backend sizes its canvas by the box of the element and draws when
 * the viewport renders.
 */
function drawFirstCpuFrame(viewport) {
  Object.defineProperty(viewport.element, 'clientWidth', { value: 200 });
  Object.defineProperty(viewport.element, 'clientHeight', { value: 100 });
  Object.defineProperty(viewport.element, 'getBoundingClientRect', {
    value: () => ({ width: 200, height: 100 }),
  });
  viewport.resize();
  viewport.render();
}

/** The backends of a sampled slice. */
const backends = [
  ['the GPU backend', {}, () => undefined],
  ['the CPU backend', { renderBackend: 'cpu' }, drawFirstCpuFrame],
];

describe.each(backends)(
  'The sampled slice path of a streaming volume on %s',
  (_, backendOptions, drawFirstFrame) => {
    let viewport;
    let provider;
    let sampleSpy;
    let quality;

    beforeEach(() => {
      jest.useFakeTimers();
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

      renderingEngineCache.set({
        id: engineId,
        getRenderer: jest.fn(() => renderer),
        getViewports: jest.fn(() => (viewport ? [viewport] : [])),
        renderViewport: jest.fn(),
      });
      viewport = new PlanarViewport({
        id: 'streaming-deliveries-viewport',
        element: document.createElement('div'),
        renderingEngineId: engineId,
        canvas: document.createElement('canvas'),
        sWidth: 200,
        sHeight: 100,
        defaultOptions: {},
      });
      provider = (type, imageId) => {
        const i = imageIds.indexOf(imageId);

        if (i < 0 || type !== MetadataModules.IMAGE_PLANE) {
          return;
        }

        return {
          imageOrientationPatient: [1, 0, 0, 0, 1, 0],
          rowCosines: [1, 0, 0],
          columnCosines: [0, 1, 0],
          imagePositionPatient: [0, 0, i * 2],
          rowPixelSpacing: 1,
          columnPixelSpacing: 1,
          rows: 6,
          columns: 8,
          frameOfReferenceUID: 'streaming-frame',
        };
      };
      metaData.addProvider(provider, 10000);
      displaySetRegistry.add(displaySetId, { imageIds, volumeId });
      quality = new Array(dimensions[2]).fill(ImageQualityStatus.FAR_REPLICATE);

      const volume = createStreamingVolume(quality);

      jest
        .spyOn(cache, 'getVolume')
        .mockImplementation((id) => (id === volumeId ? volume : undefined));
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
      jest
        .spyOn(setDefaultVolumeVOIModule, 'getDefaultVolumeVOISync')
        .mockReturnValue({ voiRange: { lower: 0, upper: 10 } });
      sampleSpy = jest
        .spyOn(sampleVolumeSliceModule, 'sampleVolumeSlice')
        .mockImplementation(({ geometry }) => ({
          pixelData: new Float32Array(geometry.width * geometry.height),
          min: 0,
          max: 1,
        }));
    });

    afterEach(() => {
      viewport.destroy();
      renderingEngineCache.delete(engineId);
      setTextureMode('3d');
      metaData.removeProvider(provider);
      displaySetRegistry.clear();
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    async function deliver(frame, status) {
      quality[frame] = status;
      triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, { volumeId });
      await waitForUpdate();
    }

    it('samples nothing for a delivery into a frame that its plane does not read, and samples for one into its frame', async () => {
      await viewport.setDisplaySets({
        displaySetId,
        options: {
          orientation: OrientationAxis.AXIAL,
          textureMode: 'auto',
          ...backendOptions,
        },
      });
      await flush();
      drawFirstFrame(viewport);
      await waitForUpdate();
      await waitForUpdate();

      expect(sampleSpy).toHaveBeenCalled();

      sampleSpy.mockClear();

      const planeFrame = viewport.getViewState().slice.sliceWorldPoint[2] / 2;
      const farFrames = [0, 9].filter(
        (frame) => Math.abs(frame - planeFrame) > 1
      );

      expect(Number.isInteger(planeFrame)).toBe(true);
      expect(farFrames.length).toBe(2);

      await deliver(farFrames[0], ImageQualityStatus.ADJACENT_REPLICATE);
      await deliver(farFrames[1], ImageQualityStatus.FULL_RESOLUTION);

      expect(sampleSpy).not.toHaveBeenCalled();

      await deliver(planeFrame, ImageQualityStatus.FULL_RESOLUTION);

      expect(sampleSpy).toHaveBeenCalled();
    });

    it('comes to rest while better data of its own frames keeps coming', async () => {
      await viewport.setDisplaySets({
        displaySetId,
        options: {
          orientation: OrientationAxis.AXIAL,
          textureMode: 'auto',
          ...backendOptions,
        },
      });
      await flush();
      drawFirstFrame(viewport);
      await waitForUpdate();
      // A plane tilted so little that it meets two frames.
      viewport.setViewState({
        orientation: {
          viewPlaneNormal: [Math.sin(0.1), 0, -Math.cos(0.1)],
          viewUp: [0, -1, 0],
        },
      });
      viewport.render();
      sampleSpy.mockClear();

      // One sample for each pixel, and not for each of the 8 x 6 voxels.
      const isOnScreenGrid = ([{ geometry }]) => geometry.width >= 200;
      const frame = Math.round(
        viewport.getViewState().slice.sliceWorldPoint[2] / 2
      );
      let updates = 0;

      // Two stages for each time that a view needs to rest.
      for (const status of [3, 4, 5, 6, 7, 6, 7]) {
        quality[frame] = status;
        triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, { volumeId });
        await jest.advanceTimersByTimeAsync(45);
        updates += sampleSpy.mock.calls.some(isOnScreenGrid) ? 0 : 1;
      }

      expect(updates).toBeGreaterThan(0);
      expect(updates).toBeLessThan(6);
    });
  }
);
