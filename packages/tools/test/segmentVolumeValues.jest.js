import { cache, Enums, ImageVolume, volumeLoader } from '@cornerstonejs/core';
import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  createDynamicPet,
  createMask,
  createMaskImages,
  createMaskVolume,
  createSeries,
  evictImage,
  measure,
  randomFrom,
  square,
  workerTasks,
} from './statisticsSetup';
import * as segmentation from '../src/stateManagement/segmentation';
import { computeMetabolicStats } from '../src/utilities/segmentation/computeMetabolicStats';
import { getSegmentLargestBidirectional } from '../src/utilities/segmentation/getSegmentLargestBidirectional';
import SegmentStatsCalculator from '../src/utilities/segmentation/SegmentStatsCalculator';

// The statistics, the metabolic volume and the largest bidirectional of segments
// in a regular volume. The expected values come from the voxels that the test
// makes, by the definition of each value, and never from a run of the library.

const [COLUMNS, ROWS, SLICES] = [13, 9, 12];
const [SX, SY, SZ] = [2, 4, 3];
const VOXEL = SX * SY * SZ;
const POSITIONS = Array.from({ length: SLICES }, (_, k) => k * SZ);
const GRID = { columns: COLUMNS, rows: ROWS, spacing: [SX, SY] };

/** A number for each voxel, no two alike, that does not follow the order. */
const shuffled = (k, i, j) => ((i + COLUMNS * (j + ROWS * k)) * 389) % 1404;
const SERIES = {
  CT: {
    ...GRID,
    modality: 'CT',
    typeOf: () => Int16Array,
    value: (...at) => shuffled(...at) - 400,
  },
  PET: {
    ...GRID,
    modality: 'PT',
    value: (...at) => Math.fround(0.1 + shuffled(...at) / 97),
  },
};
const UNITS = { CT: 'HU', PET: 'SUV' };

const sliceOf = (id) => Number(id.split(/[:_]/).pop());
/** A mask by the number of the slice, for the setup, which names the image. */
const onImages = (segmentAt) => (i, j, id) => segmentAt(i, j, sliceOf(id));

/** A box of voxels, [first, end) along each axis. */
const box =
  ([i0, i1], [j0, j1], [k0, k1]) =>
  (i, j, k) =>
    i >= i0 && i < i1 && j >= j0 && j < j1 && k >= k0 && k < k1;
const lesion = box([4, 8], [2, 6], [3, 8]);

const SHAPES = {
  'a lesion': lesion,
  'the first voxel of the volume': box([0, 1], [0, 1], [0, 1]),
  'the last voxel of the volume': box([12, 13], [8, 9], [11, 12]),
  'the first and the last voxel': (...at) =>
    SHAPES['the first voxel of the volume'](...at) ||
    SHAPES['the last voxel of the volume'](...at),
  'a lesion at the right border': box([10, 13], [3, 9], [2, 4]),
  'a lesion with empty slices in the middle': (i, j, k) =>
    lesion(i, j, k) && k !== 5 && k !== 6,
  'a vessel from the first to the last slice': (i, j, k) =>
    box([k, k + 2], [3, 6], [0, SLICES])(i, j, k),
  'every voxel': () => true,
  'scattered voxels': (i, j, k) => shuffled(k + 1, j, i) % 7 === 0,
};

/** The voxels of a mask, in the order of the volume. */
function voxelsOf(isIn, value, slices = SLICES) {
  const voxels = [];
  for (let k = 0; k < slices; k++)
    for (let j = 0; j < ROWS; j++)
      for (let i = 0; i < COLUMNS; i++)
        if (isIn(i, j, k))
          voxels.push({ at: [i, j, k], value: value(k, i, j) });
  return voxels;
}

const sum = (values) => values.reduce((total, value) => total + value, 0);
const pointOf = ([i, j, k]) => [i * SX, j * SY, k * SZ];

/** Every statistic of some voxels, by its definition. */
function expectStatistics(stats, voxels, unit) {
  const values = voxels.map(({ value }) => value);
  const count = values.length;
  const mean = sum(values) / count;
  const moment = (n) => sum(values.map((value) => (value - mean) ** n)) / count;
  const spread = moment(2);
  const sorted = [...values].sort((a, b) => a - b);

  expect(stats.count.value).toBe(count);
  expect(stats.volume.unit).toBe('mm³');
  expect(stats.volume.value).toBeCloseTo(count * VOXEL, 6);
  expect(stats.mean).toMatchObject({ value: mean, unit });
  expect(stats.median).toMatchObject({
    value: (sorted[(count - 1) >> 1] + sorted[count >> 1]) / 2,
    unit,
  });
  expect(stats.stdDev.unit).toBe(unit);
  expect(stats.stdDev.value).toBeCloseTo(Math.sqrt(spread), 6);
  expect(stats.skewness.value).toBeCloseTo(
    spread && moment(3) / spread ** 1.5,
    6
  );
  expect(stats.kurtosis.value).toBeCloseTo(
    spread && moment(4) / spread ** 2 - 3,
    6
  );
  for (const [name, value] of [
    ['max', sorted.at(-1)],
    ['min', sorted[0]],
  ]) {
    const { at } = voxels.find((voxel) => voxel.value === value);
    expect(stats[name]).toMatchObject({ value, unit, pointIJK: at });
    expect(stats[name].pointLPS).toEqual(pointOf(at));
  }
  [0, 1, 2].forEach((axis) =>
    expect(stats.center.value[axis]).toBeCloseTo(
      sum(voxels.map(({ at }) => pointOf(at)[axis])) / count,
      4
    )
  );
  expect(stats.maxIJKs.map(({ value }) => value)).toEqual(sorted.slice(-10));
  for (const { value, pointIJK } of stats.maxIJKs)
    expect(voxels).toContainEqual({ at: pointIJK, value });
}

/** The mean of a PET over the 1 cm³ sphere around a voxel. The radius has 10%
 * added and is rounded to whole voxels. */
function sphereMean([ci, cj, ck], value) {
  const [ri, rj, rk] = [SX, SY, SZ].map((size) =>
    Math.max(1, Math.round((1.1 * Math.cbrt(3000 / (4 * Math.PI))) / size))
  );
  const isIn = (i, j, k) =>
    ((i - ci) / ri) ** 2 + ((j - cj) / rj) ** 2 + ((k - ck) / rk) ** 2 <= 1;
  const values = voxelsOf(isIn, value).map((voxel) => voxel.value);
  return sum(values) / values.length;
}

/** The best sphere of those around the ten hottest voxels. */
function expectPeak(stats, voxels, value) {
  const [best] = [...voxels]
    .sort((a, b) => b.value - a.value)
    .slice(0, 10)
    .map(({ at }) => ({ at, mean: sphereMean(at, value) }))
    .sort((a, b) => b.mean - a.mean);
  expect(stats.peakValue).toMatchObject({ unit: 'SUV' });
  expect(stats.peakValue.value).toBeCloseTo(best.mean, 9);
  expect(stats.peakPoint.value).toEqual(pointOf(best.at));
  expect(stats.lesionGlycolysis.value).toBeCloseTo(
    sum(voxels.map((voxel) => voxel.value)) * VOXEL,
    6
  );
}

/** A series with its volume, and a mask of it in one of the layouts. */
const open = async (series, positions = POSITIONS, options = {}) => {
  const ids = await createSeries('series', positions, {
    ...SERIES[series],
    ...options,
  });
  await volumeLoader.createAndCacheVolumeFromImages('volume', ids);
  return ids;
};
const LAYOUTS = {
  'mask images': (id, ids, segmentAt) =>
    createMask(id, ids, onImages(segmentAt)),
  'mask images that store run lengths': (id, ids, segmentAt) =>
    createMask(
      id,
      ids,
      onImages(segmentAt),
      {},
      { voxelRepresentation: Enums.VoxelManagerEnum.RLE }
    ),
  'a mask volume': (id, _ids, segmentAt) =>
    createMaskVolume(id, 'volume', onImages(segmentAt)),
};

/** Takes labelmap images of the mask volume away, as if they had never been
 * there. */
function loseMaskImages(...slices) {
  const { imageIds, voxelManager } = cache.getVolume('seg-volume');
  slices.forEach((k) => evictImage(imageIds[k]));
  voxelManager.invalidateCache();
}
const ALL_SLICES = POSITIONS.map((_, k) => k);

/** A segmentation with one layer for each segment, so that they can overlap.
 * `label` is what the layer stores for the segment. */
function createLayers(ids, layers) {
  const labelmaps = {};
  const segmentBindings = {};
  layers.forEach(({ segment, label, isIn }, n) => {
    const labelmapId = `layer-${n}`;
    const images = createMaskImages(
      ids,
      onImages((...at) => (isIn(...at) ? label : 0))
    );
    labelmaps[labelmapId] = {
      labelmapId,
      storageKind: 'stack',
      imageIds: images.map(({ imageId }) => imageId),
      referencedImageIds: ids,
    };
    segmentBindings[segment] = { labelmapId, labelValue: label };
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: Object.fromEntries(layers.map(({ segment }) => [segment, {}])),
      representation: {
        type: 'Labelmap',
        data: { primaryLabelmapId: 'layer-0', labelmaps, segmentBindings },
      },
    },
  ]);
}

/** Another segment on every slice. It never counts. */
const withOther = (isIn) => (i, j, k) =>
  isIn(i, j, k) ? 1 : (i + j) % 3 === 0 ? 5 : 0;

describe.each(Object.keys(SERIES))('the statistics on a %s', (series) => {
  const { value } = SERIES[series];
  const unit = UNITS[series];

  describe.each(Object.keys(LAYOUTS))('with %s', (layout) => {
    it.each(Object.keys(SHAPES))('are those of %s', async (shape) => {
      LAYOUTS[layout]('seg', await open(series), withOther(SHAPES[shape]));
      const stats = await measure('seg');
      const voxels = voxelsOf(SHAPES[shape], value);
      expectStatistics(stats, voxels, unit);
      if (series === 'PET') expectPeak(stats, voxels, value);
      else expect(stats.peakValue).toBeUndefined();
      expect(workerTasks()).toEqual(['calculateSegmentsStatisticsVolume']);
    });
  });

  describe('of several segments', () => {
    // They share some slices, and each has slices of its own.
    const parts = {
      1: box([1, 5], [2, 7], [2, 6]),
      2: box([6, 12], [0, 3], [4, 10]),
      255: box([0, 13], [8, 9], [0, 12]),
    };
    const segmentAt = (...at) =>
      Number(Object.keys(parts).find((segment) => parts[segment](...at)) ?? 0);
    const setup = async () =>
      createMask('seg', await open(series), onImages(segmentAt));

    it('are one for each in individual mode', async () => {
      await setup();
      const stats = await measure('seg', {
        segmentIndices: [255, 1, 7, 2],
        mode: 'individual',
      });
      expect(Object.keys(stats)).toEqual(['1', '2', '7', '255']);
      for (const segment of Object.keys(parts)) {
        const voxels = voxelsOf(parts[segment], value);
        expectStatistics(stats[segment], voxels, unit);
        if (series === 'PET') expectPeak(stats[segment], voxels, value);
      }
      expect(stats[7].count.value).toBe(0);
      expect(stats[7].volume.value).toBe(0);
      expect(stats[7].peakValue).toBeUndefined();
    });

    it('are those of their union in collective mode', async () => {
      await setup();
      const stats = await measure('seg', { segmentIndices: [2, 1] });
      const voxels = voxelsOf(
        (...at) => parts[1](...at) || parts[2](...at),
        value
      );
      expectStatistics(stats, voxels, unit);
      if (series === 'PET') expectPeak(stats, voxels, value);
    });
  });

  describe('of segments on layers of their own', () => {
    const [first, second] = [
      box([2, 7], [2, 6], [2, 6]),
      box([5, 9], [4, 8], [4, 9]),
    ];

    it.each([
      ['with a label each', 1, 2],
      ['with the same label', 1, 1],
      ['with other labels', 3, 4],
    ])('%s', async (_name, one, two) => {
      createLayers(await open(series), [
        { segment: 1, label: one, isIn: first },
        { segment: 2, label: two, isIn: second },
      ]);
      const query = { segmentIndices: [1, 2] };
      const each = await measure('seg', { ...query, mode: 'individual' });
      expectStatistics(each[1], voxelsOf(first, value), unit);
      expectStatistics(each[2], voxelsOf(second, value), unit);
      expectStatistics(
        await measure('seg', { segmentIndices: 2 }),
        voxelsOf(second, value),
        unit
      );
      // A voxel of both counts once.
      const union = voxelsOf((...at) => first(...at) || second(...at), value);
      expectStatistics(await measure('seg', query), union, unit);
    });
  });
});

describe('the statistics', () => {
  it('put the maximum and the minimum on the first of equal voxels', async () => {
    const ids = await open('PET', POSITIONS, { value: () => 7 });
    createMask(
      'seg',
      ids,
      onImages((...at) => (lesion(...at) ? 1 : 0))
    );
    const { max, min, maxIJKs } = await measure('seg');
    expect(max).toMatchObject({ value: 7, pointIJK: [4, 2, 3] });
    expect(min).toMatchObject({ value: 7, pointIJK: [4, 2, 3] });
    // Of equal voxels the last ones are candidates for the peak.
    expect(maxIJKs.map(({ pointIJK }) => pointIJK)).toEqual(
      voxelsOf(lesion, () => 7)
        .slice(-10)
        .map(({ at }) => at)
    );
  });

  // A stack gives each image the smallest array for its values.
  it('read images that are stored in arrays of different types', async () => {
    const value = (k, i, j) =>
      k % 2 ? shuffled(k, i, j) : Math.fround(shuffled(k, i, j) / 97);
    const ids = await open('PET', POSITIONS, {
      value,
      typeOf: (k) => (k % 2 ? Int16Array : Float32Array),
    });
    createMask(
      'seg',
      ids,
      onImages((...at) => (lesion(...at) ? 1 : 0))
    );
    const voxels = voxelsOf(lesion, value);
    const stats = await measure('seg');
    expectStatistics(stats, voxels, 'SUV');
    expectPeak(stats, voxels, value);
  });

  describe('of a segment without voxels', () => {
    const setup = async () => {
      const ids = await open('PET');
      createMaskVolume('seg', 'volume', onImages(withOther(() => false)));
      return ids;
    };

    it('count 0 and have no peak', async () => {
      await setup();
      const stats = await measure('seg');
      expect(stats.count.value).toBe(0);
      expect(stats.volume).toMatchObject({ value: 0, unit: 'mm³' });
      expect(stats.mean.unit).toBe('SUV');
      expect(stats.max.pointIJK).toBeUndefined();
      expect(stats.maxIJKs).toEqual([]);
      expect(stats.peakValue).toBeUndefined();
    });

    it('do so with a single image of the volume, and load none', async () => {
      const ids = await setup();
      ids.forEach((id, k) => k !== 6 && evictImage(id));
      expect((await measure('seg')).count.value).toBe(0);
      expect(ids.filter((id) => cache.getImage(id))).toEqual([ids[6]]);
    });

    it('are undefined while the volume has no image', async () => {
      (await setup()).forEach(evictImage);
      expect(await measure('seg')).toBeUndefined();
    });
  });

  it('refuse the background, which is no segment', async () => {
    createMask('seg', await open('CT'), onImages(withOther(lesion)));
    await expect(measure('seg', { segmentIndices: 0 })).rejects.toThrow(
      'Segment index is required'
    );
  });

  it('are undefined when the images of the mask are gone', async () => {
    await open('CT');
    createMaskVolume('seg', 'volume', onImages(withOther(lesion)));
    loseMaskImages(...ALL_SLICES);
    expect(await measure('seg')).toBeUndefined();
  });

  it('leave out a slice whose mask image is gone', async () => {
    await open('CT');
    createMaskVolume(
      'seg',
      'volume',
      onImages(withOther(SHAPES['every voxel']))
    );
    loseMaskImages(0, 5);
    const voxels = voxelsOf((_i, _j, k) => k !== 0 && k !== 5, SERIES.CT.value);
    expectStatistics(await measure('seg'), voxels, 'HU');
  });

  describe('of a slice that has not loaded yet', () => {
    const setup = async () => {
      const ids = await open('CT');
      const images = createMask('seg', ids, onImages(withOther(lesion)));
      evictImage(ids[3]);
      evictImage(ids[5]);
      evictImage(ids[10]);
      return { ids, images };
    };
    const voxels = voxelsOf(lesion, SERIES.CT.value);

    it('wait for its image, and for no other', async () => {
      const { ids } = await setup();
      expectStatistics(await measure('seg'), voxels, 'HU');
      expect(ids.map((id) => !!cache.getImage(id)).indexOf(false)).toBe(10);
    });

    it('are those of the mask when they were asked for', async () => {
      const { images } = await setup();
      const asked = measure('seg');
      for (const { voxelManager } of images)
        for (let n = 0; n < COLUMNS * ROWS; n++)
          voxelManager.setAtIndex(n, n % 2);
      expectStatistics(await asked, voxels, 'HU');
    });
  });

  it('leave out a slice that the phase on display does not have', async () => {
    // The first and the last slice of the lesion, and one in the middle.
    const holes = { 2: [1, 3, 5] };
    const value = (n, i, j) => n + i / 10 + j / 100;
    const { volume, groups } = await createDynamicPet(
      [0, 2, 4, 6, 8, 10, 12],
      holes,
      { value }
    );
    const isIn = (i, j, id) =>
      groups[0].slice(1, 6).includes(id) ? square(i, j) : 0;
    createMask('seg', groups[0], isIn, { referencedVolumeId: 'pet-volume' });
    volume.dimensionGroupNumber = 2;
    const { count, mean, max, min } = await measure('seg');
    // The images of the second phase follow the seven of the first one.
    const shown = [2, 4].map((k) => sliceOf(groups[1][k]));
    expect(count.value).toBe(8);
    expect(mean.value).toBeCloseTo((shown[0] + shown[1]) / 2 + 0.45 + 0.045, 4);
    expect(min.pointIJK).toEqual([4, 4, 2]);
    expect(max.pointIJK).toEqual([5, 5, 4]);
  });

  // A pixel of three values cannot be a number of a slice.
  describe('of images in colour', () => {
    const channel = (at, n) => (shuffled(...at) * (n + 1)) % 251;
    const value = (...at) => [0, 1, 2].map((n) => channel(at, n));
    const setup = () =>
      createSeries('series', POSITIONS, {
        ...GRID,
        modality: 'OT',
        components: 3,
        typeOf: () => Uint8Array,
        value,
      });
    const values = (n) =>
      voxelsOf(lesion, (...at) => channel(at, n)).map((voxel) => voxel.value);

    it('are those of red, green and blue', async () => {
      const ids = await setup();
      await volumeLoader.createAndCacheVolumeFromImages('volume', ids);
      createMaskVolume('seg', 'volume', onImages(withOther(lesion)));
      const { count, mean, max, min, volume } = await measure('seg');
      const [red, green, blue] = [0, 1, 2].map(values);
      expect(count.value).toBe(red.length);
      expect(volume.value).toBeCloseTo(red.length * VOXEL, 6);
      expect(mean.value).toEqual(
        [red, green, blue].map((all) => sum(all) / all.length)
      );
      expect(max.value).toEqual([red, green, blue].map((a) => Math.max(...a)));
      expect(min.value).toEqual([red, green, blue].map((a) => Math.min(...a)));
      expect(workerTasks()).toEqual(['calculateSegmentsStatisticsVolume']);
    });

    it('are those of the first value in a volume that says nothing of colour', async () => {
      const imageIds = await setup();
      cache.putVolumeSync(
        'volume',
        new ImageVolume({
          volumeId: 'volume',
          imageIds,
          dimensions: [COLUMNS, ROWS, SLICES],
          spacing: [SX, SY, SZ],
          origin: [0, 0, 0],
          direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          dataType: 'Uint8Array',
          metadata: { FrameOfReferenceUID: 'frame', Modality: 'OT' },
        })
      );
      createMaskVolume('seg', 'volume', onImages(withOther(lesion)));
      const red = voxelsOf(lesion, (...at) => channel(at, 0));
      expectStatistics(await measure('seg'), red, '');
      const { tmtv, tlg } = await computeMetabolicStats({
        segmentationIds: ['seg'],
        segmentIndex: 1,
      });
      expect(tmtv).toBe(1e-3 * VOXEL * red.length);
      expect(tlg).toBe(1e-3 * VOXEL * sum(values(0)));
    });
  });
});

describe('the metabolic volume and the glycolysis', () => {
  const { value } = SERIES.PET;
  const total = (...segmentationIds) =>
    computeMetabolicStats({ segmentationIds, segmentIndex: 1 });
  const totalsOf = (isIn) => {
    const values = voxelsOf(isIn, value).map((voxel) => voxel.value);
    return {
      tmtv: 1e-3 * VOXEL * values.length,
      tlg: 1e-3 * VOXEL * sum(values),
    };
  };

  describe.each(Object.keys(LAYOUTS))('with %s', (layout) => {
    it.each(Object.keys(SHAPES))('are those of %s', async (shape) => {
      LAYOUTS[layout]('seg', await open('PET'), withOther(SHAPES[shape]));
      expect(await total('seg')).toEqual(totalsOf(SHAPES[shape]));
    });

    it('count the voxels of several masks once, in the order of the volume', async () => {
      const ids = await open('PET');
      const lesions = {
        back: box([1, 6], [1, 6], [7, 11]),
        front: box([3, 9], [4, 8], [0, 3]),
        // Overlaps both and fills the gap between them.
        middle: box([5, 7], [3, 9], [2, 9]),
        empty: () => false,
      };
      for (const [name, isIn] of Object.entries(lesions))
        LAYOUTS[layout](name, ids, withOther(isIn));
      const all = Object.values(lesions);
      expect(await total(...Object.keys(lesions))).toEqual(
        totalsOf((...at) => all.some((isIn) => isIn(...at)))
      );
    });
  });

  it('take a segment from its own layer, whatever its label', async () => {
    const other = box([5, 9], [4, 8], [4, 9]);
    createLayers(await open('PET'), [
      { segment: 2, label: 1, isIn: other },
      { segment: 1, label: 4, isIn: lesion },
    ]);
    expect(await total('seg')).toEqual(totalsOf(lesion));
  });

  it('wait for the image of a slice', async () => {
    const ids = await open('PET');
    createMask('seg', ids, onImages(withOther(lesion)));
    evictImage(ids[3]);
    evictImage(ids[10]);
    expect(await total('seg')).toEqual(totalsOf(lesion));
    expect(cache.getImage(ids[10])).toBeUndefined();
  });

  it('are 0 without voxels', async () => {
    createMask('seg', await open('PET'), onImages(withOther(() => false)));
    expect(await total('seg')).toEqual({ tmtv: 0, tlg: 0 });
  });

  it('leave out a slice whose mask image is gone', async () => {
    await open('PET');
    createMaskVolume('seg', 'volume', onImages(withOther(lesion)));
    loseMaskImages(0, 4);
    expect(await total('seg')).toEqual(
      totalsOf((i, j, k) => lesion(i, j, k) && k !== 4)
    );
  });

  it('reject a mask whose images are all gone', async () => {
    await open('PET');
    createMaskVolume('seg', 'volume', onImages(withOther(lesion)));
    loseMaskImages(...ALL_SLICES);
    await expect(total('seg')).rejects.toThrow('Incomplete data for seg');
  });
});

describe('the largest bidirectional', () => {
  const PIXEL = 2;
  const openSquare = () => open('CT', POSITIONS, { spacing: [PIXEL, PIXEL] });
  const search = (segmentIndices, options = {}) =>
    getSegmentLargestBidirectional({
      segmentationId: 'seg',
      segmentIndices,
      ...options,
    });
  /** A square of voxels on one slice, from its first column and row. */
  const block = (size, [i, j, k]) =>
    box([i, i + size], [j, j + size], [k, k + 1]);

  /** The axes go from corner to corner of the square. The outline runs half a
   * voxel outside of the centers and cuts the corners. */
  function expectBlock(result, segmentIndex, size, slice) {
    const diagonal = Math.hypot(size, size - 1) * PIXEL;
    expect(result).toMatchObject({ segmentIndex });
    expect(result.maxMajor).toBeCloseTo(diagonal, 4);
    expect(result.maxMinor).toBeCloseTo(diagonal, 4);
    for (const [, , z] of [...result.majorAxis, ...result.minorAxis])
      expect(z).toBeCloseTo(slice * SZ, 6);
  }

  describe.each(Object.keys(LAYOUTS))('with %s', (layout) => {
    it.each([
      ['in the middle', [4, 2, 5]],
      ['at the first voxel of the volume', [0, 0, 0]],
      ['at the last voxel of the volume', [COLUMNS - 5, ROWS - 5, SLICES - 1]],
    ])('crosses a block %s', async (_name, first) => {
      LAYOUTS[layout]('seg', await openSquare(), withOther(block(5, first)));
      const results = await search([1]);
      expect(results).toHaveLength(1);
      expectBlock(results[0], 1, 5, first[2]);
    });
  });

  it('is that of the largest slice of each segment', async () => {
    // Segment 1 grows and shrinks from slice 2 to 9. Segment 2 is on 2 and 3.
    const sizes = { 2: 2, 3: 3, 7: 4, 8: 5, 9: 4 };
    const segmentAt = (i, j, k) => {
      if (sizes[k] && block(sizes[k], [0, 0, k])(i, j, k)) return 1;
      return block(6, [6, 3, 2])(i, j, k) || block(3, [7, 4, 3])(i, j, k)
        ? 2
        : 0;
    };
    createMask('seg', await openSquare(), onImages(segmentAt));
    const results = await search([2, 7, 1]);
    // None for segment 7, which has no voxels.
    expect(results).toHaveLength(2);
    expectBlock(results[0], 2, 6, 2);
    expectBlock(results[1], 1, 5, 8);
  });

  it('is that of the largest slice when its outline is not regular', async () => {
    // A corner is missing on slice 5. No two points of that outline are
    // perpendicular to its major axis.
    const cut = (i, j, k) =>
      block(4, [3, 2, 5])(i, j, k) && !(i === 6 && j === 5);
    const segmentAt = (...at) =>
      cut(...at) || block(2, [3, 2, 6])(...at) ? 1 : 0;
    createMask('seg', await openSquare(), onImages(segmentAt));
    const [result] = await search([1]);
    expect(result.maxMajor).toBeCloseTo(Math.hypot(4, 3) * PIXEL, 4);
    for (const [, , z] of [...result.majorAxis, ...result.minorAxis])
      expect(z).toBeCloseTo(5 * SZ, 6);
  });

  it('is that of the union in collective mode', async () => {
    const whole = block(6, [2, 1, 6]);
    const halves = (i, j, k) => (whole(i, j, k) ? (i < 5 ? 1 : 2) : 0);
    createMask('seg', await openSquare(), onImages(halves));
    const results = await search([1, 2], { mode: 'collective' });
    expect(results).toHaveLength(1);
    expectBlock(results[0], 1, 6, 6);
  });

  it('is that of the last one of equal slices', async () => {
    const twice = (...at) =>
      block(5, [4, 2, 3])(...at) || block(5, [4, 2, 8])(...at) ? 1 : 0;
    createMask('seg', await openSquare(), onImages(twice));
    expectBlock((await search([1]))[0], 1, 5, 8);
  });

  it('comes from the layer of each segment, whatever its label', async () => {
    createLayers(await openSquare(), [
      { segment: 1, label: 1, isIn: block(4, [1, 1, 2]) },
      { segment: 2, label: 1, isIn: block(5, [3, 2, 9]) },
    ]);
    const results = await search([1, 2]);
    expect(results).toHaveLength(2);
    expectBlock(results[0], 1, 4, 2);
    expectBlock(results[1], 2, 5, 9);
  });

  it('is missing for a segment without voxels', async () => {
    createMask('seg', await openSquare(), onImages(withOther(() => false)));
    expect(await search([1])).toEqual([]);
  });

  // It is not known then whether the segment has voxels.
  it('is refused for a mask whose images are all gone', async () => {
    await openSquare();
    createMaskVolume('seg', 'volume', onImages(withOther(lesion)));
    loseMaskImages(...ALL_SLICES);
    await expect(search([1])).rejects.toThrow(
      'Incomplete labelmap data for seg'
    );
  });
});

// A series that is turned about two axes, so that no position is a whole number.
describe('random masks on a tilted series', () => {
  const [a, b] = [0.31, 0.17];
  const tilted = {
    row: [Math.cos(a), 0, Math.sin(a)],
    column: [
      Math.sin(a) * Math.sin(b),
      Math.cos(b),
      -Math.cos(a) * Math.sin(b),
    ],
    corner: [-311.37, 254.81, -873.625],
  };

  /** Blobs of a few segments, some with holes, that can reach over the border. */
  function randomMask(random, segments) {
    const upTo = (n) => Math.floor(random() * n);
    const blobs = Array.from({ length: 1 + upTo(5) }, () => ({
      segment: segments[upTo(segments.length)],
      center: [upTo(COLUMNS), upTo(ROWS), upTo(SLICES)],
      radius: 1 + upTo(4),
      density: random() < 0.3 ? 0.6 : 1,
    }));
    const labels = new Uint8Array(COLUMNS * ROWS * SLICES);
    for (const { segment, center, radius, density } of blobs)
      labels.forEach((_, n) => {
        const at = [
          n % COLUMNS,
          Math.floor(n / COLUMNS) % ROWS,
          Math.floor(n / COLUMNS / ROWS),
        ];
        const distance = Math.hypot(...at.map((x, axis) => x - center[axis]));
        if (distance <= radius && random() < density) labels[n] = segment;
      });
    return labels;
  }

  /** Numbers of very different sizes. The last digits of their sum depend on
   * the order in which they are added. */
  const value = (...at) => {
    const n = shuffled(...at);
    return Math.fround((n / 97 - 5) * 10 ** ((n % 9) - 4));
  };
  const valueOf = (n) =>
    value(
      Math.floor(n / COLUMNS / ROWS),
      n % COLUMNS,
      Math.floor(n / COLUMNS) % ROWS
    );
  const everyVoxel = Array.from({ length: 1404 }, (_, n) => valueOf(n));

  it('have a sum that tells the order of the voxels', () => {
    expect(sum(everyVoxel)).not.toBe(sum([...everyVoxel].reverse()));
  });

  /** The statistics when every voxel of the volume is looked at, in order. */
  function passOverVolume(labels, indices, mode) {
    const { imageData, spacing } = cache.getVolume('volume');
    const positionOf = createPositionCallback(imageData);
    SegmentStatsCalculator.statsInit({ storePointData: false, indices, mode });
    labels.forEach((segmentIndex, n) => {
      if (!indices.includes(segmentIndex)) return;
      const pointIJK = [
        n % COLUMNS,
        Math.floor(n / COLUMNS) % ROWS,
        Math.floor(n / COLUMNS / ROWS),
      ];
      SegmentStatsCalculator.statsCallback({
        segmentIndex,
        value: valueOf(n),
        pointIJK,
        pointLPS: positionOf(pointIJK),
      });
    });
    return SegmentStatsCalculator.getStatistics({
      spacing,
      unit: 'HU',
      hasPixelSpacing: true,
    });
  }

  it('have the values of a pass over the whole volume, to the last digit', async () => {
    const random = randomFrom(1224);
    const options = { ...tilted, value, typeOf: () => Float32Array };
    const ids = await open('CT', POSITIONS, options);
    const { dimensions, spacing, origin, direction } =
      cache.getVolume('volume');
    const voxelVolume = spacing[0] * spacing[1] * spacing[2];
    const masks = [];
    for (let run = 0; run < 25; run++) {
      const labels = randomMask(random, [1, 2, 3, 200]);
      const id = `seg-${run}`;
      masks.push({ id, labels });
      createMask(
        id,
        ids,
        onImages((i, j, k) => labels[i + COLUMNS * (j + ROWS * k)])
      );
      const asked = [1, 2, 3, 200].filter(() => random() < 0.6);
      const segmentIndices = asked.length ? asked : [3];
      const [first] = segmentIndices;

      expect(await measure(id, { segmentIndices, mode: 'individual' })).toEqual(
        passOverVolume(labels, segmentIndices, 'individual')
      );
      expect(await measure(id, { segmentIndices })).toEqual(
        passOverVolume(
          labels.map((label) => (segmentIndices.includes(label) ? first : 0)),
          [first],
          'collective'
        )
      );

      // The newest mask first, so that its slices are often not the first ones.
      const lesions = masks.slice(-1 - (run % 3)).reverse();
      const values = everyVoxel.filter((_, n) =>
        lesions.some((mask) => mask.labels[n] === first)
      );
      expect(
        await computeMetabolicStats({
          segmentationIds: lesions.map((mask) => mask.id),
          segmentIndex: first,
        })
      ).toEqual({
        tmtv: 1e-3 * voxelVolume * values.length,
        tlg: 1e-3 * voxelVolume * sum(values),
      });

      expect(
        await getSegmentLargestBidirectional({
          segmentationId: id,
          segmentIndices,
        })
      ).toEqual(
        globalThis.mockComputeWorker.getSegmentLargestBidirectionalInternal({
          segmentationInfo: {
            scalarData: labels,
            dimensions,
            spacing,
            origin,
            direction,
          },
          indices: segmentIndices,
        })
      );
    }
  });
});
