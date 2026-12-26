import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  getWebWorkerManager,
  imageLoader,
  init as initCore,
  metaData,
  type Types,
} from '@cornerstonejs/core';
import {
  destroy,
  Enums,
  init as initTools,
  segmentation,
  utilities,
} from '@cornerstonejs/tools';

// The compute worker ends when it was idle for a while, so a job often runs in a
// worker that has just started. All voxels are known, and the worker is the
// real one.

const { computeMetabolicStats, getSegmentLargestBidirectional } =
  utilities.segmentation;
const { generateContourSetsFromLabelmap } = utilities.contours;

/** The setting of the application, in ms. The default is 2000. */
const IDLE = 100;
const SIZE = 16;
/** Columns and rows of the lesion: 9 x 9 pixels of 1 x 1 mm on each slice. */
const FIRST = 3;
const END = 12;
const PER_SLICE = 81;

/** Slices 2.5 mm apart make a volume. Each one has the value 10, 20, 30 or 40. */
const CT = {
  modality: 'CT',
  positions: [0, 2.5, 5, 7.5],
  valueOf: (k: number) => 10 * (k + 1),
  lesion: [1, 2],
};
/** The slice at 6 mm is missing, so the images are measured one by one. */
const PET = {
  modality: 'PT',
  positions: [0, 3, 9, 12],
  valueOf: (k: number) => k + 1,
  lesion: [0, 1, 2, 3],
};
const series: Record<string, typeof CT> = { ct: CT, pet: PET };

const provider = (type: string, imageId: string) => {
  const name = imageId.split(':')[0];
  if (!series[name]) return;
  if (type === 'generalSeriesModule')
    return { modality: series[name].modality, seriesInstanceUID: name };
  if (type === 'scalingModule' && name === 'pet') return { suvbw: 1 };
};

/** Caches a series, and a mask with the lesion under the same name. */
function addSeries(name: string) {
  const { positions, valueOf, modality, lesion } = series[name];
  const imageIds = positions.map((_, k) => `${name}:${k}`);
  positions.forEach((z, k) => {
    const image = imageLoader.createAndCacheLocalImage(imageIds[k], {
      scalarData: new Float32Array(SIZE * SIZE).fill(valueOf(k)),
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: [0, 0, z],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
    });
    if (modality === 'PT') image.preScale = { enabled: true, scaled: true };
  });
  displaySetRegistry.add(name, { imageIds });
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  for (const k of lesion)
    for (let j = FIRST; j < END; j++)
      for (let i = FIRST; i < END; i++)
        masks[k].voxelManager.setAtIndex(j * SIZE + i, 1);
  segmentation.addSegmentations([
    {
      segmentationId: name,
      segments: { 1: { label: 'lesion' } },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
}

const manager = getWebWorkerManager();
const runningWorker = () =>
  manager.workerRegistry.compute?.nativeWorkers[0] ?? null;
const untilEnded = () =>
  expect.poll(runningWorker, { timeout: 10 * IDLE }).toBeNull();

const statisticsOf = (segmentationId: string) =>
  segmentation.get(segmentationId).segment(1).computeStatistics();
const diameterOf = (segmentationId: string) =>
  getSegmentLargestBidirectional({ segmentationId, segmentIndices: 1 });
/** From corner to corner of 9 x 9 pixels, without the cut corners. */
const DIAMETER = Math.hypot(9, 8);

/** Every job of the worker, through the function that applications call. */
const jobs: Record<string, () => Promise<void>> = {
  async 'the statistics of a volume'() {
    const stats = await statisticsOf('ct');
    expect(stats.count.value).toBe(2 * PER_SLICE);
    expect(stats.mean).toMatchObject({ value: 25, unit: 'HU' });
    expect(stats.min).toMatchObject({ value: 20, pointIJK: [3, 3, 1] });
    expect(stats.max).toMatchObject({ value: 30, pointIJK: [3, 3, 2] });
    expect(stats.stdDev.value).toBeCloseTo(5, 6);
    expect(stats.volume.unit).toBe('mm³');
    expect(stats.volume.value).toBeCloseTo(2 * PER_SLICE * 2.5, 6);
  },
  async 'the statistics of a PET with a missing slice'() {
    const stats = await statisticsOf('pet');
    expect(stats.count.value).toBe(4 * PER_SLICE);
    expect(stats.mean).toMatchObject({ value: 2.5, unit: 'SUV' });
    expect(stats.max.value).toBe(4);
    expect(stats.volume).toMatchObject({
      value: 4 * PER_SLICE * 3,
      unit: 'mm³',
    });
    expect(stats.lesionGlycolysis.value).toBeCloseTo(4 * PER_SLICE * 3 * 2.5);
  },
  async 'the metabolic volume'() {
    const { tmtv, tlg } = await computeMetabolicStats({
      segmentationIds: ['pet'],
      segmentIndex: 1,
    });
    expect(tmtv).toBeCloseTo((4 * PER_SLICE * 3) / 1000, 6);
    expect(tlg).toBeCloseTo((4 * PER_SLICE * 3 * 2.5) / 1000, 6);
  },
  async 'the largest bidirectional of a volume'() {
    const [found, ...others] = await diameterOf('ct');
    expect(others).toEqual([]);
    expect(found.segmentIndex).toBe(1);
    expect(found.maxMajor).toBeCloseTo(DIAMETER, 5);
  },
  async 'the largest bidirectional of single images'() {
    const [found, ...others] = await diameterOf('pet');
    expect(others).toEqual([]);
    expect(found.maxMajor).toBeCloseTo(DIAMETER, 5);
  },
  async 'the contours'() {
    const [set, ...others] = await generateContourSetsFromLabelmap({
      segmentation: segmentation.state.getSegmentation('ct'),
    });
    expect(others).toEqual([]);
    expect(set.sliceContours.map(({ sliceIndex }) => sliceIndex)).toEqual([
      1, 2,
    ]);
    set.sliceContours.forEach(({ contours, polyData }, n) => {
      expect(contours.map(({ type }) => type)).toEqual(['CLOSED_PLANAR']);
      const limits = [0, 1, 2].map((axis) => {
        const values = polyData.points.map(
          (point: Types.Point3) => point[axis]
        );
        return [Math.min(...values), Math.max(...values)];
      });
      // Halfway between the pixels inside and outside.
      const z = CT.positions[CT.lesion[n]];
      expect(limits).toEqual([
        [FIRST - 0.5, END - 0.5],
        [FIRST - 0.5, END - 0.5],
        [z, z],
      ]);
    });
  },
};

beforeEach(() => {
  initCore();
  initTools({
    computeWorker: {
      autoTerminateOnIdle: { enabled: true, idleTimeThreshold: IDLE },
    },
  });
  metaData.addProvider(provider, 20000);
  addSeries('ct');
  addSeries('pet');
});

afterEach(async () => {
  await untilEnded();
  segmentation.removeAllSegmentations();
  displaySetRegistry.clear();
  cache.purgeCache();
  metaData.removeProvider(provider);
  destroy();
});

describe('the compute worker', () => {
  test.each(Object.keys(jobs))('starts again for %s', async (name) => {
    // Another job runs in the first worker, and that one ends.
    await statisticsOf('ct');
    const first = runningWorker();
    expect(first).toBeInstanceOf(Worker);
    await untilEnded();

    await jobs[name]();
    expect(runningWorker()).toBeInstanceOf(Worker);
    expect(runningWorker()).not.toBe(first);
  });

  test('takes all jobs one after the other, and ends after the idle time of the application', async () => {
    await jobs['the contours']();
    const worker = runningWorker();
    for (const run of Object.values(jobs)) {
      await run();
      expect(runningWorker()).toBe(worker);
    }
    const start = performance.now();
    await untilEnded();
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test('says what went wrong in a job, and goes on with the next one', async () => {
    const broken = manager.executeTask(
      'compute',
      'computeMetabolicStats',
      // No list of parts.
      {}
    );
    await expect(broken).rejects.toThrow(/parts|iterable|undefined/);
    const worker = runningWorker();
    await jobs['the metabolic volume']();
    expect(runningWorker()).toBe(worker);
  });
});
