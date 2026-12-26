import { volumeLoader } from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  breakImage,
  createMask,
  createSeries,
  hideMetadataUntilLoaded,
  measure,
  square,
  workerTasks,
} from './statisticsSetup';

// The scenarios of the contributor pull requests #3290 (borders) and #3304
// (labelmaps without a volume), on real images, masks and worker functions.
const PET = { modality: 'PT' };
const at = (ci, cj, slice) => (i, j, id) =>
  i === ci && j === cj && (slice === undefined || id.endsWith(`:${slice}`))
    ? 1
    : 0;
const peakOf = async (options) =>
  (await measure('seg', options)).peakValue?.value;

/** The mean over the voxels within the 1 cm³ sphere, by its definition: the
 * radius has 10% added and is rounded to whole voxels. */
function sphereMean(center, positions, value, [sx, sy], depth, size = 16) {
  const r = Math.cbrt(3000 / (4 * Math.PI)) * 1.1;
  const [rx, ry, rz] = [sx, sy, depth].map(
    (s) => Math.max(1, Math.round(r / s)) * s
  );
  const values = [];
  positions.forEach((z, k) => {
    for (let j = 0; j < size; j++)
      for (let i = 0; i < size; i++) {
        const x = ((i - center[0]) * sx) / rx;
        const y = ((j - center[1]) * sy) / ry;
        const dz = (z - positions[center[2]]) / rz;
        if (x * x + y * y + dz * dz <= 1 + 1e-9) values.push(value(k, i, j));
      }
  });
  return values.reduce((a, b) => a + b, 0) / values.length;
}

describe('the SUV peak near the border of a volume', () => {
  const uniform = { ...PET, value: () => 10 };

  it.each([
    ['the middle', 8, 8, 10],
    ['the first slice', 8, 8, 0],
    ['the second slice', 8, 8, 1],
    ['the last slice', 8, 8, 19],
    ['the left column', 0, 8, 10],
    ['the right column', 15, 8, 10],
    ['the top row', 8, 0, 10],
    ['the bottom row', 8, 15, 10],
    ['a corner', 0, 0, 0],
  ])('is 10 in a uniform PET at %s', async (_name, i, j, k) => {
    const ids = await createSeries(
      'pet',
      Array.from({ length: 20 }, (_, z) => z),
      uniform
    );
    createMask('seg', ids, at(i, j, k));
    expect(await peakOf()).toBeCloseTo(10, 6);
    expect(workerTasks()).toEqual(['calculateSegmentsStatisticsVolume']);
  });

  // Beyond a column lies the next row in memory, and beyond a row the next
  // slice. The three lines at the border are hot, the opposite side is cold.
  it.each([
    ['left', [0, 4], (i) => i < 3],
    ['right', [7, 4], (i) => i > 4],
    ['top', [4, 0], (_i, j) => j < 3],
    ['bottom', [4, 7], (_i, j) => j > 4],
  ])('reads nothing beyond the %s border', async (_name, [i, j], isHot) => {
    const ids = await createSeries('pet', [0, 3, 6, 9, 12], {
      ...PET,
      spacing: [4, 4],
      size: 8,
      value: (_k, x, y) => (isHot(x, y) ? 10 : 0),
    });
    createMask('seg', ids, at(i, j, 2));
    expect(await peakOf()).toBeCloseTo(10, 6);
  });

  it('averages only the voxels inside at a hot corner', async () => {
    const ids = await createSeries('pet', [0, 3, 6, 9, 12], {
      ...PET,
      spacing: [4, 4],
      size: 8,
      value: (k, i, j) => (k + i + j === 0 ? 10 : 0),
    });
    createMask('seg', ids, at(0, 0, 0));
    expect(await peakOf()).toBeCloseTo(10 / 11, 6);
  });
});

describe('the SUV peak of a labelmap without a volume', () => {
  const spacing = [2, 2];
  const value = (k, i, j) => 1 + k + ((i * 7 + j * 3) % 5);
  const options = { ...PET, spacing, value };

  it('gives every statistic when a slice is missing', async () => {
    const positions = [0, 2, 4, 8, 10];
    const ids = await createSeries('pet', positions, options);
    createMask('seg', ids, square);
    const stats = await measure('seg');
    expect(workerTasks()).toEqual(['calculateSegmentsStatisticsStack']);
    expect(stats.mean.unit).toBe('SUV');
    expect(stats.max.value).toBeGreaterThan(0);
    expect(stats.volume.value).toBe(5 * 4 * 8);
    expect(stats.lesionGlycolysis.value).toBeCloseTo(
      stats.volume.value * stats.mean.value,
      6
    );
    expect(stats.peakValue.value).toBeGreaterThan(0);
    expect(stats.array).toContain(stats.peakValue);
  });

  it('averages the slices where they really lie', async () => {
    const positions = [0, 2, 4, 8, 10];
    const ids = await createSeries('pet', positions, options);
    createMask('seg', ids, at(8, 8, 2));
    const stats = await measure('seg');
    expect(stats.peakValue.value).toBeCloseTo(
      sphereMean([8, 8, 2], positions, value, spacing, 2),
      6
    );
    expect(stats.peakPoint.value).toEqual([16, 16, 4]);
    // Neither a circle on one slice nor the slices at even steps.
    expect(stats.peakValue.value).not.toBeCloseTo(
      sphereMean([8, 8, 0], [4], (_k, i, j) => value(2, i, j), spacing, 2),
      3
    );
    expect(stats.peakValue.value).not.toBeCloseTo(
      sphereMean([8, 8, 2], [0, 2.5, 5, 7.5, 10], value, spacing, 2.5),
      3
    );
  });

  it('is the peak of the volume when the missing slice is far away', async () => {
    const even = Array.from({ length: 12 }, (_, k) => 2 * k);
    const whole = await createSeries('whole', even, options);
    const gap = await createSeries('gap', [...even, 40], options);
    createMask('seg', whole, at(8, 8, 5));
    createMask('gap', gap, at(8, 8, 5));
    const expected = await peakOf();
    expect(workerTasks()).toEqual(['calculateSegmentsStatisticsVolume']);
    const { peakValue } = await measure('gap');
    expect(peakValue.value).toBeCloseTo(expected, 6);
  });

  it.each([
    ['with only the images', false],
    ['beside the loaded volume', true],
  ])('reads the slices without masks, %s', async (_name, volume) => {
    const positions = [0, 2, 4, 6, 8, 10, 12];
    const ids = await createSeries('pet', positions, options);
    if (volume) await volumeLoader.createAndCacheVolumeFromImages('pet', ids);
    createMask('seg', ids.slice(2, 5), at(8, 8, 3));
    expect(await peakOf()).toBeCloseTo(
      sphereMean([8, 8, 3], positions, value, spacing, 2),
      6
    );
  });

  it('is on the right slice of an oblique series', async () => {
    const c = Math.SQRT1_2;
    const positions = [0, 4, 8, 16];
    const ids = await createSeries('pet', positions, {
      ...options,
      row: [c, 0, c],
      column: [0, 1, 0],
      corner: [12.5, -40, -300],
    });
    createMask('seg', ids, at(8, 8, 3));
    expect(await peakOf()).toBeCloseTo(
      sphereMean([8, 8, 3], positions, value, spacing, 4),
      6
    );
  });

  it('gives each segment its own peak', async () => {
    const ids = await createSeries('pet', [0, 30, 50], options);
    createMask('seg', ids, (i, j, id) =>
      square(i, j) ? (id.endsWith(':0') ? 2 : 1) : 0
    );
    const stats = await measure('seg', {
      segmentIndices: [1, 2],
      mode: 'individual',
    });
    expect(stats[1].peakPoint.value[2]).toBe(50);
    expect(stats[2].peakPoint.value[2]).toBe(0);
    expect(stats[1].peakValue.value).toBeGreaterThan(stats[2].peakValue.value);
  });

  it('gives no peak for an empty segment', async () => {
    const ids = await createSeries('pet', [0, 2, 8], options);
    createMask('seg', ids, () => 0);
    const stats = await measure('seg');
    expect(stats.count.value).toBe(0);
    expect(stats.peakValue).toBeUndefined();
  });

  it('loads the slices around the segment', async () => {
    const positions = [0, 2, 4, 6, 8, 40];
    const ids = await createSeries('pet', positions, {
      ...options,
      loaded: [2],
    });
    createMask('seg', [ids[2]], at(8, 8));
    expect(await peakOf()).toBeCloseTo(
      sphereMean([8, 8, 2], positions, value, spacing, 2),
      6
    );
  });

  it('finds the slices whose position is known only after loading', async () => {
    const positions = [0, 2, 4, 6, 8];
    const ids = await createSeries('pet', positions, {
      ...options,
      plane: { sliceThickness: 2 },
      loaded: [2],
    });
    [0, 1, 3, 4].forEach((k) => hideMetadataUntilLoaded(ids[k]));
    createMask('seg', [ids[2]], at(8, 8));
    expect(await peakOf()).toBeCloseTo(
      sphereMean([8, 8, 2], positions, value, spacing, 2),
      6
    );
  });

  it('keeps the other statistics when a slice around it does not load', async () => {
    const ids = await createSeries('pet', [0, 2, 4, 6], {
      ...options,
      loaded: [1],
    });
    breakImage(ids[2]);
    createMask('seg', [ids[1]], square);
    const stats = await measure('seg');
    expect(stats.peakValue).toBeUndefined();
    expect(stats.mean.value).toBeGreaterThan(0);
    expect(stats.max.value).toBeGreaterThan(0);
    expect(stats.volume.value).toBe(4 * 8);
    expect(stats.lesionGlycolysis.value).toBeCloseTo(
      stats.volume.value * stats.mean.value,
      6
    );
  });

  it('measures no peak in HU', async () => {
    const ids = await createSeries('ct', [0, 2, 8], {
      ...options,
      modality: 'CT',
    });
    createMask('seg', ids, square);
    const stats = await measure('seg');
    expect(stats.mean.unit).toBe('HU');
    expect(stats.peakValue).toBeUndefined();
    expect(stats.lesionGlycolysis).toBeUndefined();
  });

  // The loader fills in 1 x 1, and a sphere of 1 cm³ needs a size in mm.
  it.each([
    ['an even series', [0, 2, 4, 6]],
    ['a series with a missing slice', [0, 2, 6]],
  ])('measures no peak on %s without a pixel size', async (_name, places) => {
    const ids = await createSeries('pet', places, {
      ...options,
      spacing: [1, 1],
      plane: { hasPixelSpacing: false },
    });
    createMask('seg', ids, square);
    const stats = await measure('seg');
    expect(stats.max).toMatchObject({ unit: 'SUV' });
    expect(stats.volume.unit).toBe('voxels');
    expect(stats.peakValue).toBeUndefined();
    expect(stats.peakPoint).toBeUndefined();
  });
});
