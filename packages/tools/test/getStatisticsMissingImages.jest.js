import { volumeLoader } from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  breakImage,
  createDynamicPet,
  createMask,
  createSeries,
  evictImage,
  hideMetadataUntilLoaded,
  measure,
  square,
  workerTasks,
} from './statisticsSetup';

const PET = { modality: 'PT', spacing: [2, 2] };
const summary = ({ count, mean, min, volume, peakValue }) => ({
  count: count.value,
  mean: mean.value,
  min: min.value,
  volume: volume.value,
  peak: peakValue && Number(peakValue.value.toFixed(6)),
});

// A volume gives 0 for an image that is not there. That is a value of the PET
// too, so it must never count as one.
describe('statistics of a volume with images that have not arrived', () => {
  const setup = async () => {
    const positions = [0, 3, 6, 9, 12, 15, 18, 21];
    const ids = await createSeries('pet', positions, {
      ...PET,
      value: () => 10,
    });
    await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
    createMask(
      'seg',
      ids,
      (i, j, id) => (id.endsWith(':3') ? square(i, j) : 0),
      {
        referencedVolumeId: 'pet-volume',
      }
    );
    return ids;
  };
  const VALUES = { count: 4, mean: 10, min: 10, volume: 48, peak: 10 };

  it('load the image under the segment', async () => {
    evictImage((await setup())[3]);
    expect(summary(await measure('seg'))).toEqual(VALUES);
    expect(workerTasks()).toEqual(['calculateSegmentsStatisticsVolume']);
  });

  it('reject when it does not load', async () => {
    const ids = await setup();
    evictImage(ids[3]);
    breakImage(ids[3]);
    await expect(measure('seg')).rejects.toThrow(/no file/);
  });

  // The others were there when the statistics began to wait. Their voxels are not
  // 0 now, they are gone.
  it('reject when an image leaves while they wait for another one', async () => {
    const ids = await createSeries('pet', [0, 3, 6, 9], PET);
    const { voxelManager } = await volumeLoader.createAndCacheVolumeFromImages(
      'pet-volume',
      ids
    );
    createMask('seg', ids, square, { referencedVolumeId: 'pet-volume' });
    evictImage(ids[1]);
    voxelManager.invalidateSlice(1);
    const asked = measure('seg');
    evictImage(ids[2]);
    voxelManager.invalidateSlice(2);
    await expect(asked).rejects.toThrow(
      `The image ${ids[2]} under the segmentation is not in the cache`
    );
    expect(workerTasks()).toEqual([]);
  });

  it('load the images around the segment for the peak', async () => {
    const positions = [0, 3, 6, 9, 12, 15, 18, 21];
    const value = (k) => (k === 3 ? 10 : 4);
    const ids = await createSeries('pet', positions, { ...PET, value });
    await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
    createMask(
      'seg',
      ids,
      (i, j, id) => (id.endsWith(':3') ? square(i, j) : 0),
      {
        referencedVolumeId: 'pet-volume',
      }
    );
    const whole = summary(await measure('seg'));
    expect(whole.peak).toBeLessThan(9);
    evictImage(ids[2]);
    evictImage(ids[4]);
    expect(summary(await measure('seg'))).toEqual(whole);
  });

  it('have no peak, but all else, when one of those does not load', async () => {
    const ids = await setup();
    evictImage(ids[4]);
    breakImage(ids[4]);
    expect(summary(await measure('seg'))).toEqual({
      ...VALUES,
      peak: undefined,
    });
  });

  it('do not need the images far away', async () => {
    const ids = await setup();
    evictImage(ids[7]);
    breakImage(ids[7]);
    expect(summary(await measure('seg'))).toEqual(VALUES);
  });
});

describe('statistics of a phase that misses a slice', () => {
  it.each([
    ['for all slices', [0, 1, 2, 3], 16, 12],
    ['for some slices', [1, 2], 8, 4],
  ])(
    'leave it out, with a shared mask %s',
    async (_name, slices, first, second) => {
      const { volume, groups } = await createDynamicPet([0, 2, 4, 6], {
        2: [2],
      });
      const sources = slices.map((k) => groups[0][k]);
      createMask('seg', sources, square, { referencedVolumeId: 'pet-volume' });
      const of = (count, value) => ({
        count,
        mean: value,
        min: value,
        volume: 2 * count,
        peak: value,
      });
      expect(summary(await measure('seg'))).toEqual(of(first, 100));
      volume.dimensionGroupNumber = 2;
      expect(summary(await measure('seg'))).toEqual(of(second, 200));
    }
  );

  it('are undefined when the mask is on that slice only', async () => {
    const { volume, groups } = await createDynamicPet([0, 2, 4, 6], { 2: [2] });
    createMask('seg', [groups[0][2]], square, {
      referencedVolumeId: 'pet-volume',
    });
    volume.dimensionGroupNumber = 2;
    expect(await measure('seg')).toBeUndefined();
  });

  it('never read the masks or the values of another phase', async () => {
    const { volume, groups } = await createDynamicPet([0, 2, 4, 6], { 2: [2] });
    createMask('seg', groups.flat().filter(Boolean), square, {
      referencedVolumeId: 'pet-volume',
    });
    volume.dimensionGroupNumber = 2;
    expect(summary(await measure('seg'))).toMatchObject({
      count: 12,
      mean: 200,
      peak: 200,
    });
  });

  it('take the peak from their phase when the headers come late', async () => {
    const positions = [0, 2, 4, 6, 8];
    const ids = await createSeries('pet', [...positions, ...positions], {
      ...PET,
      phases: [1, 1, 1, 1, 1, 2, 2, 2, 2, 2],
      value: (k) => (k < 5 ? 100 : 200),
      plane: { sliceThickness: 2 },
      loaded: [7],
    });
    ids.forEach((id, k) => k !== 7 && hideMetadataUntilLoaded(id));
    createMask('seg', [ids[7]], square);
    expect(summary(await measure('seg'))).toEqual({
      count: 4,
      mean: 200,
      min: 200,
      volume: 4 * 8,
      peak: 200,
    });
  });
});

describe('the unit of a PET without a factor to SUV', () => {
  const lesion = (i, j, id) => (/:[12]$/.test(id) ? square(i, j) : 0);

  describe.each([
    ['even', [0, 3, 6, 9]],
    ['uneven', [0, 3, 6, 15]],
  ])('over %s slices', (_name, positions) => {
    const measureWith = async (suvbw) => {
      const ids = await createSeries('pet', positions, { ...PET, suvbw });
      createMask('seg', ids, lesion);
      return measure('seg');
    };

    it.each([
      ['on no slice', 0, 'BQML'],
      ['on one slice of the lesion', (k) => (k === 2 ? 1 : 0), 'unknown'],
      ['on the other slice of it', (k) => (k === 1 ? 1 : 0), 'unknown'],
    ])('with one %s', async (_factor, suvbw, unit) => {
      const stats = await measureWith(suvbw);
      expect(stats.mean).toMatchObject({ value: 25, unit });
      expect(stats.volume).toMatchObject({ value: 8 * 4 * 3, unit: 'mm³' });
      expect(stats.peakValue).toBeUndefined();
      expect(stats.lesionGlycolysis).toBeUndefined();
    });

    it('is SUV when only slices away from the lesion have none', async () => {
      const stats = await measureWith((k) => (k === 1 || k === 2 ? 1 : 0));
      expect(stats.mean).toMatchObject({ value: 25, unit: 'SUV' });
      expect(stats.lesionGlycolysis).toMatchObject({
        value: 25 * 96,
        unit: 'mm³·SUV',
      });
    });
  });
});

describe('the SUV peak at the border of a series with missing slices', () => {
  // The lone slice at 24 mm has the step of the series, 3 mm.
  const positions = [0, 3, 6, 12, 24, 33, 36, 39];
  const at = (ci, cj, slice) => (i, j, id) =>
    i === ci && j === cj && id.endsWith(`:${slice}`) ? 1 : 0;

  it.each([
    ['the first slice', 8, 8, 0],
    ['the last slice', 8, 8, 7],
    ['a corner of the first slice', 0, 0, 0],
    ['a corner of the last slice', 15, 15, 7],
    ['the edge of a lone slice', 0, 8, 4],
  ])('is 10 in a uniform PET at %s', async (_name, i, j, k) => {
    const ids = await createSeries('pet', positions, {
      ...PET,
      value: () => 10,
    });
    createMask('seg', ids, at(i, j, k));
    const { peakValue, volume } = await measure('seg');
    expect(peakValue.value).toBeCloseTo(10, 6);
    expect(volume.value).toBe(2 * 2 * 3);
  });

  it('of a lone slice holds no voxel of a slice that is not there', async () => {
    const value = (k) => (k === 4 ? 10 : 1000);
    const ids = await createSeries('pet', positions, { ...PET, value });
    createMask('seg', ids, at(8, 8, 4));
    // The next slices lie 9 and 12 mm away, outside the sphere.
    expect((await measure('seg')).peakValue.value).toBeCloseTo(10, 6);
  });
});
