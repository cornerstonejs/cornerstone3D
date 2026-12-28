import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import {
  BlendModes,
  ImageQualityStatus,
  InterpolationType,
} from '../src/enums';
import { getConfiguration } from '../src/init';
import VoxelManager from '../src/utilities/VoxelManager';
import {
  getScreenSliceGeometry,
  PlanarSliceSampler,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';
import {
  CPU_SLICE_REST_DELAY_MS,
  getRestDelay,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuSliceRest';
import {
  createPlanarLoadingUpdates,
  PLANAR_LOADING_UPDATE_MS,
} from '../src/RenderingEngine/Viewports/Planar/planarLoadingUpdates';
import { getPlanarFrameDeliveryKey } from '../src/RenderingEngine/Viewports/Planar/planarOverlayFrames';

/**
 * What the frames of a load leave of the picture of a view that nobody moves:
 * its slices, its slice of the screen grid and the steps of its slab.
 */

const DIMENSIONS = [96, 80, 60];
const direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function createVolume() {
  const scalarData = new Int16Array(
    DIMENSIONS[0] * DIMENSIONS[1] * DIMENSIONS[2]
  ).map((_, index) => (index * 7919) % 1000);
  const imageData = vtkImageData.newInstance({
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction,
  });

  imageData.setDimensions(DIMENSIONS);

  return {
    volumeId: 'loading-volume',
    scalarData,
    imageData,
    dimensions: DIMENSIONS,
    spacing: [1, 1, 1],
    direction,
    origin: [0, 0, 0],
    dataType: 'Int16Array',
    isDynamicVolume: () => false,
    voxelManager: VoxelManager.createScalarVolumeVoxelManager({
      dimensions: DIMENSIONS,
      scalarData,
    }),
  };
}

const camera = {
  focalPoint: [47.5, 39.5, 29.5],
  viewPlaneNormal: [0, Math.sin(0.3), Math.cos(0.3)],
  viewUp: [0, Math.cos(0.3), -Math.sin(0.3)],
  parallelScale: 40,
  position: [47.5, 39.5 + Math.sin(0.3), 29.5 + Math.cos(0.3)],
};
const screenOf = (parallelScale = 40, canvasWidth = 150, canvasHeight = 120) =>
  getScreenSliceGeometry({
    camera: { ...camera, parallelScale },
    canvasWidth,
    canvasHeight,
  });
const linear = { interpolationType: InterpolationType.LINEAR };

describe('a view at rest while its volume loads', () => {
  const planar = getConfiguration().rendering.planar;
  const { cpuSlab } = planar;
  let volume;
  let sampler;

  beforeEach(() => {
    planar.cpuSlab = { ...cpuSlab, maxVoxelSamples: 0 };
    volume = createVolume();
    sampler = new PlanarSliceSampler({
      enlargesColours: true,
      sampleSlabsInSteps: true,
    });
  });

  afterEach(() => {
    planar.cpuSlab = cpuSlab;
  });

  /** Changes the voxels in place, as frames that arrive do. */
  const changeVoxels = () => volume.scalarData.fill(500);

  describe('for frames that its plane does not read', () => {
    it('keeps its slices, and samples another plane again', () => {
      const next = { ...camera, focalPoint: [47.5, 39.5, 31.5] };
      const coarse = sampler.sample(volume, camera, linear, screenOf());

      sampler.prefetch(volume, next, linear);
      sampler.invalidateOtherPlanes();

      const fine = sampler.sampleFiner(volume, camera, linear, screenOf());

      expect(fine).toBeDefined();
      expect(fine).not.toBe(coarse);
      sampler.invalidateOtherPlanes();
      expect(sampler.sample(volume, camera, linear, screenOf())).toBe(fine);

      const { misses } = sampler.getStatistics();

      sampler.sample(volume, next, linear, screenOf());
      expect(sampler.getStatistics()).toMatchObject({
        misses: misses + 1,
        hits: 0,
      });
    });

    it('lets the steps of its slab run to their end', () => {
      const inputs = {
        ...linear,
        slab: {
          thickness: 50,
          blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
        },
      };

      expect(sampler.sample(volume, camera, inputs, screenOf()).coarse).toBe(
        true
      );

      let slab;

      while (sampler.hasPendingSteps()) {
        slab = sampler.continueSampling(volume, -Infinity);
        sampler.invalidateOtherPlanes();
      }

      expect(slab?.coarse).toBeUndefined();
      expect(sampler.getSlice()).toBe(slab);
    });

    it('does not revive a slice that other changes made stale', () => {
      const before = sampler.sample(volume, camera, linear, screenOf());

      sampler.invalidateFrames();
      sampler.invalidateOtherPlanes();
      expect(sampler.sample(volume, camera, linear, screenOf())).not.toBe(
        before
      );
    });
  });

  describe('for frames that its plane reads', () => {
    it('is still sampled on the screen grid, from the voxels of now', () => {
      sampler.sample(volume, camera, linear, screenOf());
      changeVoxels();
      sampler.invalidateFrames();

      const fine = sampler.sampleFiner(volume, camera, linear, screenOf());

      expect([fine.width, fine.height]).toEqual([150, 120]);
      expect(fine.max).toBe(500);
      expect(sampler.sample(volume, camera, linear, screenOf())).toBe(fine);
    });

    it('goes from one sharp slice to the next', () => {
      sampler.sample(volume, camera, linear, screenOf());
      sampler.sampleFiner(volume, camera, linear, screenOf());
      changeVoxels();
      sampler.invalidateFrames();

      const slice = sampler.sample(volume, camera, linear, screenOf());

      expect([slice.width, slice.height]).toEqual([150, 120]);
      expect(slice.max).toBe(500);
    });

    it.each([
      ['an edit', () => sampler.invalidate(), screenOf()],
      ['a zoom', () => sampler.invalidateFrames(), screenOf(30)],
    ])('starts with the quick slice after %s', (_name, change, screen) => {
      const coarse = sampler.sample(volume, camera, linear, screenOf());

      sampler.sampleFiner(volume, camera, linear, screenOf());
      change();

      const slice = sampler.sample(volume, camera, linear, screen);

      expect([slice.width, slice.height]).toEqual([
        coarse.width,
        coarse.height,
      ]);
    });

    it('does not sample on the screen grid after an edit that no request has seen', () => {
      sampler.sample(volume, camera, linear, screenOf());
      sampler.invalidate();
      expect(
        sampler.sampleFiner(volume, camera, linear, screenOf())
      ).toBeUndefined();
    });

    it('starts no steps for a slab whose frames still arrive', () => {
      const inputs = {
        ...linear,
        slab: { thickness: 6, blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND },
      };

      const screen = screenOf(40, 600, 500);

      sampler.sample(volume, camera, inputs, screen);
      expect(sampler.hasPendingSteps()).toBe(false);
      sampler.invalidateFrames();
      sampler.sampleFiner(volume, camera, inputs, screen);
      expect(sampler.hasPendingSteps()).toBe(false);

      // The next request samples what arrived, and then nothing more comes.
      sampler.sample(volume, camera, inputs, screen);
      sampler.sampleFiner(volume, camera, inputs, screen);
      expect(sampler.hasPendingSteps()).toBe(true);
    });
  });
});

describe('getRestDelay', () => {
  const none = { hasPendingSteps: () => false };
  const steps = { hasPendingSteps: () => true };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('counts from the last change of the view, whatever arrives', () => {
    const moves = { changedAt: performance.now() };

    expect(getRestDelay(moves, none)).toBe(CPU_SLICE_REST_DELAY_MS);
    jest.advanceTimersByTime(30);
    expect(getRestDelay(moves, none)).toBe(CPU_SLICE_REST_DELAY_MS - 30);
    jest.advanceTimersByTime(500);
    expect(getRestDelay(moves, none)).toBe(0);
    expect(getRestDelay({}, none)).toBe(CPU_SLICE_REST_DELAY_MS);
  });

  it('waits for a pause before the steps of a slab', () => {
    const moves = { changedAt: performance.now() };

    jest.advanceTimersByTime(500);
    expect(getRestDelay(moves, steps)).toBe(CPU_SLICE_REST_DELAY_MS);
  });
});

describe('the pause after an update of a load', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** The times of the updates of `ms` each, with deliveries all the time. */
  function timesOf(ms, count) {
    const times = [];
    const updates = createPlanarLoadingUpdates(() => {
      times.push(performance.now());
      jest.setSystemTime(Date.now() + ms);
      jest.advanceTimersByTime(ms);
    });

    while (times.length < count) {
      updates.soon();
      jest.advanceTimersByTime(4);
    }
    updates.cancel();

    return times.slice(1).map((time, index) => time - times[index]);
  }

  it('leaves three quarters of the time to the page', () => {
    const [first, ...gaps] = timesOf(80, 5);

    expect(first).toBeGreaterThanOrEqual(320);
    gaps.forEach((gap) => {
      expect(gap).toBeGreaterThanOrEqual(320);
      expect(gap).toBeLessThan(320 + 2 * PLANAR_LOADING_UPDATE_MS);
    });
  });

  it('keeps every tick for a short update', () => {
    timesOf(10, 6).forEach((gap) =>
      expect(gap).toBeLessThan(1.5 * PLANAR_LOADING_UPDATE_MS)
    );
  });
});

describe('the delivery key of a plane that reads many frames', () => {
  const FULL = ImageQualityStatus.FULL_RESOLUTION;

  /** A volume whose record is the lowest quality of the frames of a region. */
  function streamingVolume(quality) {
    return {
      ...createVolume(),
      getVoxelQuality: ({ region }) => {
        const frames = quality.slice(region[2][0], region[2][1] + 1);

        return {
          missing: frames.filter((status) => !status).length,
          status: Math.min(...frames.map((status) => status ?? 0)),
        };
      },
    };
  }

  it('stands once all of them hold their final data, for whatever else arrives', () => {
    const quality = Array(DIMENSIONS[2]).fill(undefined);
    const volume = streamingVolume(quality);
    const keyOf = () => getPlanarFrameDeliveryKey(volume, camera);

    // The plane meets the frames 17 to 42.
    expect(keyOf()).toBeUndefined();
    quality.fill(FULL, 10, 50);
    quality[30] = ImageQualityStatus.LOSSY;
    expect(keyOf()).toBeUndefined();
    quality[30] = FULL;

    const key = keyOf();

    expect(key).toMatch(/complete/);
    quality[55] = FULL;
    expect(keyOf()).toBe(key);
    // Another plane has a key of its own.
    expect(
      getPlanarFrameDeliveryKey(volume, {
        ...camera,
        focalPoint: [47.5, 39.5, 31.5],
      })
    ).not.toBe(key);
    quality[30] = undefined;
    expect(keyOf()).toBeUndefined();
  });
});
