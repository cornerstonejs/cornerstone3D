import { cache, volumeLoader } from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  breakImage,
  createDynamicPet,
  createMask,
  createMaskVolume,
  createSeries,
  evictImage,
  measure,
  workerTasks,
} from './statisticsSetup';

// Where the SUV peak lies. One voxel alone is the hottest, in a cold place, and
// the next nine are in a warm lesion. In a volume the peak is the best of the
// spheres around these ten. Without a volume it is the one around the hottest
// voxel. The two answers are 10.5 and 1.4 here, so a test sees which one it is.
const SIZE = 16;
const SPACING = [2, 2];
const STEP = 2;
const EVEN = Array.from({ length: 9 }, (_, k) => STEP * k);
/** Slices far from the lesion are missing before the last one. */
const MISSING_FAR = [...EVEN, 40];
const HOTTEST = [4, 4, 4];
const HOTTEST_VALUE = 50;

/** The value of a pixel on the slice `k`. The values of the lesion differ, so
 * the ten hottest voxels are the same ones whatever the order. */
const value = (k, i, j) => {
  if (i === HOTTEST[0] && j === HOTTEST[1] && k === HOTTEST[2])
    return HOTTEST_VALUE;
  const isWarm = [i - 11, j - 11, k - 4].every((d) => Math.abs(d) <= 2);
  return isWarm ? 20 + (i * 25 + j * 5 + k) / 1000 : 1;
};
const both = (i, j) => (i >= 3 && j >= 3 && i <= 13 && j <= 13 ? 1 : 0);
const PET = { modality: 'PT', spacing: SPACING, value };

/** The mean over the 1 cm³ sphere around a voxel, by its definition: the radius
 * has 10% added and is rounded to whole voxels. */
function sphereMean([ci, cj, ck], positions = EVEN, of = value) {
  const radius = 1.1 * Math.cbrt(3000 / (4 * Math.PI));
  const [rx, ry, rz] = [...SPACING, STEP].map(
    (size) => Math.max(1, Math.round(radius / size)) * size
  );
  let [sum, count] = [0, 0];
  positions.forEach((z, k) => {
    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++) {
        const x = ((i - ci) * SPACING[0]) / rx;
        const y = ((j - cj) * SPACING[1]) / ry;
        const dz = (z - positions[ck]) / rz;
        if (x * x + y * y + dz * dz > 1 + 1e-9) continue;
        sum += of(k, i, j);
        count++;
      }
  });
  return sum / count;
}

/** The voxels of the masked pixels, hottest first. */
function byValue(positions = EVEN, of = value) {
  const voxels = [];
  positions.forEach((_, k) => {
    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++) if (both(i, j)) voxels.push([i, j, k]);
  });
  return voxels.sort(([a, b, c], [d, e, f]) => of(f, d, e) - of(c, a, b));
}

const pointOf = ([i, j, k], positions = EVEN) => [
  SPACING[0] * i,
  SPACING[1] * j,
  positions[k],
];

function expectPeak({ peakValue, peakPoint, max }, center, positions, of) {
  expect(max.value).toBe(HOTTEST_VALUE);
  expect(peakValue.unit).toBe('SUV');
  expect(peakValue.value).toBeCloseTo(sphereMean(center, positions, of), 4);
  peakPoint.value.forEach((position, axis) =>
    expect(position).toBeCloseTo(pointOf(center, positions)[axis], 4)
  );
}

const series = (positions = EVEN, options = {}) =>
  createSeries('pet', positions, { ...PET, ...options });
const loadVolume = (ids) =>
  volumeLoader.createAndCacheVolumeFromImages('pet', ids);

/** A complete 4D mask on a pane that shows the first phase, with or without
 * the volume of the series in the cache. */
async function measure4D(isCached) {
  const { groups } = await createDynamicPet(
    EVEN,
    {},
    { spacing: SPACING, value: (n, i, j) => value(n % EVEN.length, i, j) }
  );
  createMask('seg', groups.flat(), both);
  if (!isCached) cache.removeVolumeLoadObject('pet-volume');
  return measure('seg', {
    viewport: {
      id: 'pane',
      type: 'planar',
      getViewState: () => ({ dimensionGroupNumber: 1 }),
      getCurrentImageId: () => groups[0][4],
      getImageIds: () => groups.flat(),
      getVolumeIds: () => (isCached ? ['pet-volume'] : []),
      getDisplaySets: () => [{ displaySetId: 'pet' }],
      getFrameOfReferenceUID: () => 'frame',
      getViewReference: () => ({
        displaySetId: 'pet',
        dimensionGroupNumber: 1,
      }),
    },
  });
}

it('has a dataset that tells the two rules apart', () => {
  const [first, ...next] = byValue().slice(0, 10);

  expect(first).toEqual(HOTTEST);
  next.forEach(([i, j]) => expect(Math.min(i, j)).toBeGreaterThan(8));
  expect(sphereMean(HOTTEST)).toBeLessThan(2);
  expect(Math.max(...next.map((voxel) => sphereMean(voxel)))).toBeGreaterThan(
    10
  );
});

describe('without a volume the peak lies around the hottest voxel', () => {
  it.each([
    [
      'masks for some slices',
      EVEN,
      async () => createMask('seg', (await series()).slice(2, 7), both),
    ],
    [
      'masks for some slices, beside the loaded volume',
      EVEN,
      async () => {
        const ids = await series();

        await loadVolume(ids);
        createMask('seg', ids.slice(2, 7), both);
      },
    ],
    [
      'a missing slice',
      MISSING_FAR,
      async () => createMask('seg', await series(MISSING_FAR), both),
    ],
    [
      'a missing slice, and a mask that is stored as a volume',
      MISSING_FAR,
      async () => {
        await loadVolume(await series(MISSING_FAR));
        createMaskVolume('seg', 'pet', both);
      },
    ],
    [
      'a missing slice within the sphere',
      EVEN.filter((_, k) => k !== 5),
      async () => {
        const positions = EVEN.filter((_, k) => k !== 5);

        createMask('seg', await series(positions), both);
      },
    ],
  ])('%s', async (_name, positions, open) => {
    await open();

    const stats = await measure('seg');

    expect(workerTasks()).toEqual(['calculateSegmentsStatisticsStack']);
    expectPeak(stats, HOTTEST, positions);
    expect(stats.mean.value).toBeGreaterThan(1);
    expect(stats.volume.unit).toBe('mm³');
  });
});

describe('in a regular volume it is the best of the ten hottest voxels', () => {
  const best = byValue()
    .slice(0, 10)
    .reduce((a, b) => (sphereMean(b) > sphereMean(a) ? b : a));

  it.each([
    ['a mask of images', async () => createMask('seg', await series(), both)],
    [
      'a mask of images, beside the loaded volume',
      async () => {
        const ids = await series();

        await loadVolume(ids);
        createMask('seg', ids, both);
      },
    ],
    [
      'a mask that is stored as a volume',
      async () => {
        await loadVolume(await series());
        createMaskVolume('seg', 'pet', both);
      },
    ],
  ])('%s', async (_name, open) => {
    await open();
    expectPeak(await measure('seg'), best);
    expect(workerTasks()).toEqual(['calculateSegmentsStatisticsVolume']);
  });

  // The images of a phase are read one by one while its volume is not cached.
  // What is loaded must not change the peak.
  it.each([
    ['in the cache', true, 'calculateSegmentsStatisticsVolume'],
    ['not in the cache', false, 'calculateSegmentsStatisticsStack'],
  ])('a phase of a 4D series, its volume %s', async (_name, cached, task) => {
    expectPeak(await measure4D(cached), best);
    expect(workerTasks()).toEqual([task]);
  });
});

describe('the hottest voxel', () => {
  it('is that of each segment', async () => {
    const ids = await series();
    const cold = (i, j) => i <= 6 && j <= 6;

    createMask('seg', ids.slice(2, 7), (i, j) =>
      both(i, j) ? (cold(i, j) ? 1 : 2) : 0
    );

    const { 1: first, 2: second } = await measure('seg', {
      segmentIndices: [1, 2],
      mode: 'individual',
    });

    expectPeak(first, HOTTEST);

    const warmest = byValue().find(([i, j]) => !cold(i, j));

    expect(warmest).toEqual([13, 13, 6]);
    expect(second.max.value).toBeCloseTo(value(6, 13, 13), 4);
    expect(second.peakPoint.value).toEqual(pointOf(warmest));
    expect(second.peakValue.value).toBeCloseTo(sphereMean(warmest), 4);
  });

  it.each([
    ['the first one read', [4, 4, 2]],
    ['the last one read', [4, 4, 6]],
  ])('is the one in the warmer place of two, as %s', async (_name, warm) => {
    const cool = [4, 12, 4];
    const isAt = (voxel, k, i, j) =>
      voxel[0] === i && voxel[1] === j && voxel[2] === k;
    const twins = (k, i, j) => {
      if (isAt(warm, k, i, j) || isAt(cool, k, i, j)) return HOTTEST_VALUE;
      const near = [i, j, k].every((x, axis) => Math.abs(x - warm[axis]) <= 1);
      return near ? 5 : 1;
    };

    createMask('seg', (await series(EVEN, { value: twins })).slice(1, 8), both);
    expectPeak(await measure('seg'), warm, EVEN, twins);
  });

  it('needs no image around the other hot voxels', async () => {
    // The hottest voxel is on slice 1. Its sphere ends at slice 4.
    const positions = Array.from({ length: 16 }, (_, k) => STEP * k);
    const apart = (k, i, j) =>
      i === 4 && j === 4 && k === 1
        ? HOTTEST_VALUE
        : i >= 9 && j >= 9 && k >= 11 && k <= 12
          ? 20
          : 1;
    const ids = await series(positions, { value: apart });
    const masked = [ids[1], ids[11], ids[12]];

    createMask('seg', masked, both);

    const before = await measure('seg');

    expectPeak(before, [4, 4, 1], positions, apart);
    // Not masked, and within the spheres of the warm voxels only.
    evictImage(ids[14]);
    breakImage(ids[14]);
    expect((await measure('seg')).peakValue).toEqual(before.peakValue);

    // Within the sphere of the hottest voxel: only the peak is missing.
    evictImage(ids[3]);
    breakImage(ids[3]);

    const without = await measure('seg');

    expect(without.peakValue).toBeUndefined();
    expect(without.peakPoint).toBeUndefined();
    expect(without.max).toEqual(before.max);
    expect(without.mean).toEqual(before.mean);
    expect(without.volume).toEqual(before.volume);
    expect(without.lesionGlycolysis).toEqual(before.lesionGlycolysis);
  });
});
