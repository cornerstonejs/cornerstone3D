import {
  cache,
  Enums,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  breakImage,
  createMask,
  createMaskVolume,
  createSeries,
  hideMetadataUntilLoaded,
  measure,
  randomFrom,
  square,
} from './statisticsSetup';
import * as segmentation from '../src/stateManagement/segmentation';

const EVEN = [0, 3, 6, 9, 12, 15];
const pick = (ids, slices) => slices.map((k) => ids[k]);

/** The volume of a mask with 4 voxels of 1 x 1 mm on each masked slice. */
async function volumeOf(positions, masked, options) {
  const ids = await createSeries('ct', positions, options);
  createMask('seg', masked ? pick(ids, masked) : ids, square);
  const { volume, count } = await measure('seg');
  expect(count.value).toBe(4 * (masked ?? positions).length);
  return `${volume.value} ${volume.unit}`;
}

describe('the volume of a segment takes its depth from the source images', () => {
  // Overlapping slices: the thickness in the files would count tissue twice.
  const overlapping = { plane: { sliceThickness: 5 } };

  it.each([
    ['every slice of a regular series', EVEN, undefined, 72],
    ['three neighbouring slices of six', EVEN, [1, 2, 3], 36],
    ['every other slice', EVEN, [0, 2, 4], 36],
    ['slices with a hole between them', EVEN, [0, 1, 4], 36],
    ['one slice of six', EVEN, [2], 12],
    ['a series with a missing slice', [0, 3, 6, 12, 15, 18], undefined, 72],
    ['a mask away from the missing slice', [0, 3, 6, 9, 15], [0, 1, 2], 36],
    ['a last slice behind a missing one', [0, 3, 6, 12], undefined, 48],
    ['3 mm slices, then 5 mm slices', [0, 3, 6, 11, 16, 21], undefined, 96],
    ['slices listed out of order', [6, 0, 15, 3, 12], undefined, 60],
  ])('%s', async (_name, positions, masked, expected) => {
    expect(await volumeOf(positions, masked, overlapping)).toBe(
      `${expected} mm³`
    );
  });

  it('gives a partial mask the same volume beside the loaded volume', async () => {
    const ids = await createSeries('ct', EVEN);
    await volumeLoader.createAndCacheVolumeFromImages('ct-volume', ids);
    createMask('seg', pick(ids, [1, 2, 3]), square, {
      referencedVolumeId: 'ct-volume',
    });
    expect((await measure('seg')).volume.value).toBe(36);
  });

  it('measures a labelmap volume over a series with a missing slice by its images', async () => {
    const ids = await createSeries('ct', [0, 3, 6, 12, 15, 18]);
    await volumeLoader.createAndCacheVolumeFromImages('ct-volume', ids);
    const mask = volumeLoader.createAndCacheDerivedLabelmapVolume('ct-volume', {
      volumeId: 'mask-volume',
    });
    // The even grid of the volume has steps of 3.6 mm.
    expect(mask.spacing[2]).toBeCloseTo(3.6);
    for (let k = 0; k < 6; k++) mask.voxelManager.setAtIJK(4, 4, k, 1);
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: { volumeId: 'mask-volume', referencedVolumeId: 'ct-volume' },
        },
      },
    ]);
    const { volume, mean } = await measure('seg');
    expect(volume.value).toBe(18);
    expect(mean.value).toBe(35);
  });

  it('sums the slices of each segment on its own', async () => {
    const ids = await createSeries('ct', [0, 3, 6, 11, 16, 21]);
    createMask('seg', ids, (i, j, id) =>
      square(i, j) ? (ids.indexOf(id) < 3 ? 1 : 2) : 0
    );
    const stats = await measure('seg', {
      segmentIndices: [1, 2],
      mode: 'individual',
    });
    expect(stats[1].volume.value).toBe(36);
    expect(stats[2].volume.value).toBe(60);
  });

  it('keeps an axial stack and a coronal localizer apart', async () => {
    const axial = await createSeries('axial', [0, 2.5], {
      displaySet: false,
    });
    const localizer = await createSeries('coronal', [0], {
      column: [0, 0, -1],
      displaySet: false,
      plane: { sliceThickness: 8 },
    });
    createMask('seg', [...axial, ...localizer], square);
    expect((await measure('seg')).volume.value).toBe(4 * (2.5 + 2.5 + 8));
  });

  it('never exceeds the stated thickness when a file is not loaded', async () => {
    const ids = await createSeries('ct', EVEN, {
      plane: { sliceThickness: 3 },
      loaded: [0, 3],
    });
    [1, 2, 4, 5].forEach((k) => hideMetadataUntilLoaded(ids[k]));
    createMask('seg', pick(ids, [0, 3]), square);
    expect((await measure('seg')).volume.value).toBe(24);
  });
});

// The loader of WADO-URI and local files knows a position only from the file.
describe('overlapping slices whose neighbours have not loaded', () => {
  const POSITIONS = [0, 2.5, 5, 7.5, 10, 12.5, 15];

  async function open(masked) {
    const ids = await createSeries('ct', POSITIONS, {
      plane: { sliceThickness: 5 },
      loaded: masked,
    });
    ids.forEach((id, k) => masked.includes(k) || hideMetadataUntilLoaded(id));
    createMask('seg', pick(ids, masked), square);
    return ids;
  }

  it.each([
    ['a lone slice', [3], 10],
    ['the first slice', [0], 10],
    ['slices apart, not in the order of the series', [5, 1], 20],
  ])('count tissue once, for %s', async (_name, masked, volume) => {
    await open(masked);
    expect((await measure('seg')).volume).toMatchObject({
      value: volume,
      unit: 'mm³',
    });
  });

  it('load the files next to the slice only', async () => {
    const ids = await open([3]);
    await measure('seg');
    expect(ids.map((id) => !!cache.getImage(id))).toEqual(
      POSITIONS.map((_, k) => k >= 2 && k <= 4)
    );
  });

  it('take the stated thickness when those do not load', async () => {
    const ids = await open([3]);
    breakImage(ids[2]);
    breakImage(ids[4]);
    expect((await measure('seg')).volume.value).toBe(20);
  });
});

describe('a depth that waits for files, without a stated thickness', () => {
  it('is known when the other files have loaded', async () => {
    const ids = await createSeries('ct', EVEN, { loaded: [0, 3] });
    [1, 2, 4, 5].forEach((k) => hideMetadataUntilLoaded(ids[k]));
    createMask('seg', pick(ids, [0, 3]), square);
    expect((await measure('seg')).volume).toMatchObject({
      value: 24,
      unit: 'mm³',
    });
  });

  it('stays unknown when one of them does not load', async () => {
    const ids = await createSeries('ct', EVEN, { loaded: [0, 3] });
    [1, 2, 4, 5].forEach((k) => hideMetadataUntilLoaded(ids[k]));
    breakImage(ids[2]);
    createMask('seg', pick(ids, [0, 3]), square);
    expect((await measure('seg')).volume).toMatchObject({
      value: 8,
      unit: 'voxels',
    });
  });
});

describe('a slice whose neighbours are missing', () => {
  /** The depth of each slice, measured with a mask on that slice alone. */
  async function depthsOf(positions, plane) {
    const ids = await createSeries('ct', positions, { plane });
    const depths = [];
    for (const [k, id] of ids.entries()) {
      createMask(`seg${k}`, [id], square);
      const { volume } = await measure(`seg${k}`);
      expect(volume.unit).toBe('mm³');
      depths.push(Number((volume.value / 4).toFixed(3)));
    }
    return depths;
  }
  const all = (depth, count) => new Array(count).fill(depth);
  const thickness = (mm) => ({ sliceThickness: mm });

  it.each([
    ['on both sides', [0, 3, 6, 12, 18, 21, 24]],
    ['on both sides, in a short series', [0, 3, 9, 15, 18]],
    ['on both sides, listed out of order', [18, 0, 24, 12, 3, 21, 6]],
    ['on both sides, below the origin', [-24, -21, -18, -12, -6, -3, 0]],
    ['with holes of two sizes', [0, 3, 6, 12, 21, 24, 27]],
    ['with a wide hole on both sides', [0, 3, 6, 21, 33, 36, 39]],
    ['three times in a row', [0, 3, 6, 12, 21, 30, 36, 39, 42]],
    ['between slices that miss one', [0, 3, 6, 12, 24, 36, 42, 45, 48]],
    ['at the end', [0, 3, 6, 9, 15, 21]],
    ['at the start', [0, 6, 12, 15, 18, 21]],
    ['at the end, with holes of two sizes', [0, 3, 6, 9, 15, 24]],
  ])('%s has the spacing of its series', async (_name, positions) => {
    expect(await depthsOf(positions)).toEqual(all(3, positions.length));
    // Contiguous, thin and overlapping slices: the thickness is not the depth.
    for (const mm of [3, 1, 5]) {
      segmentation.removeAllSegmentations();
      const plane = thickness(mm);
      expect(await depthsOf(positions, plane)).toEqual(
        all(3, positions.length)
      );
    }
  });

  it('allows for rounded positions', async () => {
    const positions = [0, 3.27, 6.54, 9.81, 16.35, 22.89, 26.16, 29.43].map(
      (z) => Math.round(z * 10) / 10
    );
    for (const depth of await depthsOf(positions))
      expect(Math.abs(depth - 3.27)).toBeLessThan(0.1);
  });

  it.each([
    [
      'the spacing that a series changes to',
      [0, 5, 10, 15, 25, 35, 45],
      undefined,
      [5, 5, 5, 5, 10, 10, 10],
    ],
    [
      'the spacing of thin slices',
      [0, 10, 20, 30, 50, 70, 90],
      thickness(1),
      [10, 10, 10, 10, 20, 20, 20],
    ],
    [
      'the spacing of the last slices, which are thicker',
      [0, 5, 10, 15, 25, 35],
      (k) => thickness(k < 4 ? 5 : 10),
      [5, 5, 5, 5, 10, 10],
    ],
    [
      'the distance that the file states',
      [0, 5, 10, 15, 25, 35],
      (k) => ({ spacingBetweenSlices: k < 4 ? 5 : 10 }),
      [5, 5, 5, 5, 10, 10],
    ],
    [
      'a gap that is no whole number of steps',
      [0, 3, 6, 13, 20, 23, 26],
      undefined,
      [3, 3, 3, 7, 3, 3, 3],
    ],
    [
      'a gap that is as usual as the other one',
      [0, 3, 6, 12, 18],
      undefined,
      [3, 3, 3, 6, 6],
    ],
    [
      'a wider spacing up to the last slice',
      [0, 3, 6, 9, 12, 18, 24, 30],
      thickness(3),
      [3, 3, 3, 3, 3, 6, 6, 6],
    ],
    [
      'a wider spacing of thin slices within a series',
      [0, 10, 20, 40, 60, 80, 90, 100],
      thickness(1),
      [10, 10, 10, 20, 20, 10, 10, 10],
    ],
    ['gaps that grow', [0, 2, 6, 14], undefined, [2, 2, 4, 4]],
    ['a wide spacing', [0, 10, 20, 30], thickness(1), [10, 10, 10, 10]],
  ])('keeps %s', async (_name, positions, plane, expected) => {
    expect(await depthsOf(positions, plane)).toEqual(expected);
  });

  // Every other slice is missing, so the wide gap repeats like a spacing.
  it.each([
    ['the file states the distance', { spacingBetweenSlices: 3 }, 3],
    ['the slices are as thick as those on both sides', thickness(3), 3],
    ['the file states nothing', undefined, 6],
  ])('over a longer part when %s', async (_name, plane, depth) => {
    const positions = [0, 3, 6, 12, 18, 24, 27, 30];
    expect(await depthsOf(positions, plane)).toEqual(
      positions.map((z) => (z === 12 || z === 18 ? depth : 3))
    );
  });

  it('is measured alike beside the loaded volume and in a mask volume', async () => {
    const ids = await createSeries('ct', [0, 3, 6, 12, 18, 21, 24]);
    await volumeLoader.createAndCacheVolumeFromImages('ct-volume', ids);
    createMask('seg', ids, square, { referencedVolumeId: 'ct-volume' });
    expect((await measure('seg')).volume.value).toBe(4 * 7 * 3);
    createMaskVolume('mask', 'ct-volume', square);
    expect((await measure('mask')).volume.value).toBe(4 * 7 * 3);
  });

  it('has the step of random series that state it, whatever is missing', async () => {
    const random = randomFrom(20261222);
    for (let run = 0; run < 60; run++) {
      const step = [1.25, 2, 3.27, 5][Math.floor(random() * 4)];
      const rate = 0.2 + 0.4 * random();
      const kept = Array.from({ length: 30 }, (_, k) => k).filter(
        (k) => k < 2 || random() > rate
      );
      const positions = kept.map((k) => k * step);
      const plane = { spacingBetweenSlices: step };
      const ids = await createSeries(`ct${run}`, positions, { plane });
      createMask(`seg${run}`, ids, square);
      const { volume } = await measure(`seg${run}`);
      expect(volume.value).toBeCloseTo(4 * step * kept.length, 6);
      // Without that statement, a slice never gets more than its closest gap.
      const plain = await createSeries(`plain${run}`, positions);
      createMask(`plain${run}`, plain, square);
      const measured = (await measure(`plain${run}`)).volume.value;
      const gaps = positions.map((z, k) =>
        Math.min(
          ...[z - positions[k - 1], positions[k + 1] - z].filter((n) => n > 0)
        )
      );
      const sum = gaps.reduce((a, b) => a + b);
      expect(measured).toBeLessThanOrEqual(4 * sum + 1e-6);
      expect(measured).toBeGreaterThanOrEqual(4 * step * kept.length - 1e-6);
    }
  });
});

describe('the volume of a single image', () => {
  const HALF = { spacing: [0.5, 0.5] };

  it.each([
    ['slice thickness', { sliceThickness: 3 }],
    ['spacing between slices', { spacingBetweenSlices: 3 }],
  ])('uses the %s of the file', async (_name, plane) => {
    expect(await volumeOf([0], undefined, { ...HALF, plane })).toBe('3 mm³');
  });

  it('prefers the distance to the next slice when the series has one', async () => {
    const plane = { sliceThickness: 5 };
    expect(await volumeOf(EVEN, [2], { ...HALF, plane })).toBe('3 mm³');
  });

  it('keeps the depth that an application gives a volume of one slice', async () => {
    const [id] = await createSeries('ct', [0], HALF);
    const mask = volumeLoader.createLocalVolume('mask-volume', {
      dimensions: [16, 16, 1],
      spacing: [0.5, 0.5, 4],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      scalarData: new Uint8Array(256).fill(1, 0, 4),
      metadata: { FrameOfReferenceUID: 'frame' },
    });
    await volumeLoader.createAndCacheVolumeFromImages('ct-volume', [id]);
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: { volumeId: mask.volumeId, referencedVolumeId: 'ct-volume' },
        },
      },
    ]);
    const { volume } = await measure('seg');
    expect(`${volume.value} ${volume.unit}`).toBe('4 mm³');
  });
});

describe('a volume is never made up', () => {
  it.each([
    ['no depth', { modality: 'MG' }],
    [
      'no position and no depth',
      { modality: 'US', plane: { usingDefaultValues: true } },
    ],
    [
      // The loaders fill in 1 x 1 mm and set the flag.
      'no pixel spacing',
      {
        modality: 'OT',
        spacing: [1, 1],
        plane: { sliceThickness: 3, usingDefaultValues: true },
      },
    ],
  ])('reports voxels for a single image with %s', async (_name, options) => {
    expect(
      await volumeOf([0], undefined, { spacing: [0.5, 0.5], ...options })
    ).toBe('4 voxels');
  });

  it('reports voxels for frames without positions', async () => {
    const ids = await createSeries('us', [0, 0, 0], {
      modality: 'US',
      spacing: [0.5, 0.5],
      plane: { usingDefaultValues: true },
    });
    createMask('seg', ids, square);
    const { volume, array } = await measure('seg');
    expect(`${volume.value} ${volume.unit}`).toBe('12 voxels');
    expect(array).toContainEqual(volume);
  });

  it('uses a real pixel spacing and thickness without a position', async () => {
    const options = {
      modality: 'CR',
      spacing: [0.5, 0.5],
      plane: { usingDefaultValues: true, sliceThickness: 2 },
    };
    expect(await volumeOf([0], undefined, options)).toBe('2 mm³');
  });

  // Both files have no position, so usingDefaultValues is set for both.
  it.each([
    ['a stated 1 x 1 mm', true, '12 mm³'],
    ['a missing spacing', false, '4 voxels'],
  ])('tells %s from the other', async (_name, hasPixelSpacing, expected) => {
    const plane = {
      sliceThickness: 3,
      usingDefaultValues: true,
      hasPixelSpacing,
    };
    expect(await volumeOf([0], undefined, { modality: 'OT', plane })).toBe(
      expected
    );
  });

  it('reports voxels for a labelmap volume over images without a pixel spacing', async () => {
    const plane = { hasPixelSpacing: false };
    const ids = await createSeries('ct', EVEN, { plane });
    await volumeLoader.createAndCacheVolumeFromImages('ct-volume', ids);
    createMask('seg', ids, square, { referencedVolumeId: 'ct-volume' });
    const { volume } = await measure('seg');
    expect(`${volume.value} ${volume.unit}`).toBe('24 voxels');
  });

  it('gives an empty segment a volume of 0', async () => {
    const ids = await createSeries('ct', [0, 3, 9]);
    createMask('seg', ids, () => 0);
    const { count, volume, array, ...rest } = await measure('seg');
    expect(count.value).toBe(0);
    expect(`${volume.value} ${volume.unit}`).toBe('0 mm³');
    // There is no voxel, so its extremes lie nowhere.
    expect(rest).not.toHaveProperty('maxLPS');
    expect(rest).not.toHaveProperty('minLPS');
    expect(array.map(({ value }) => value)).not.toContain(null);
  });
});

describe('a calibration of the user counts for segments as for the ROI tools', () => {
  const { calibratedPixelSpacingMetadataProvider: calibrations } = utilities;
  const { USER, UNCALIBRATED } = Enums.CalibrationTypes;

  beforeAll(() => metaData.addProvider(calibrations.get));
  afterEach(() => calibrations.clear());
  afterAll(() => metaData.removeProvider(calibrations.get));

  // 4 voxels of a 3 mm slice. A scale of 2 halves both sides of a pixel.
  it.each([
    ['no spacing and a scale', false, { type: USER, scale: 2 }, '3 mm³'],
    ['a spacing and a scale', true, { type: USER, scale: 2 }, '3 mm³'],
    [
      'no spacing and a spacing of the user',
      false,
      { type: USER, rowPixelSpacing: 0.5, columnPixelSpacing: 2 },
      '12 mm³',
    ],
    ['a mark as uncalibrated', true, { type: UNCALIBRATED }, '4 voxels'],
  ])(
    'one image with %s',
    async (_name, hasPixelSpacing, calibration, expected) => {
      const plane = {
        sliceThickness: 3,
        usingDefaultValues: true,
        hasPixelSpacing,
      };
      const [id] = await createSeries('ct', [0], { modality: 'OT', plane });
      calibrations.add(id, calibration);
      createMask('seg', [id], square);
      const { volume } = await measure('seg');
      expect(`${volume.value} ${volume.unit}`).toBe(expected);
    }
  );

  it('one image that the statistics read as a volume, at its real position', async () => {
    const [id] = await createSeries('ct', [0], {
      plane: { sliceThickness: 3 },
    });
    calibrations.add(id, { type: USER, scale: 2 });
    await volumeLoader.createAndCacheVolumeFromImages('ct-volume', [id]);
    createMask('seg', [id], square, { referencedVolumeId: 'ct-volume' });
    const { volume, maxIJKs } = await measure('seg');
    expect(`${volume.value} ${volume.unit}`).toBe('3 mm³');
    for (const { pointIJK, pointLPS } of maxIJKs)
      expect(pointLPS.slice(0, 2)).toEqual(pointIJK.slice(0, 2));
  });

  // `usingDefaultValues` says that something was filled in, here the pixel
  // spacing. The instance states the place of the image. The slices overlap, so
  // their thickness would count tissue twice.
  describe('on images whose file has no pixel spacing', () => {
    const OVERLAPPING = [0, 2.5, 5, 7.5];

    async function volumeWith(instanceOf) {
      const plane = {
        sliceThickness: 5,
        usingDefaultValues: true,
        hasPixelSpacing: false,
      };
      const ids = await createSeries('ct', OVERLAPPING, {
        corner: [10, 20, 30],
        plane,
      });
      const provider = (type, id) =>
        type === 'instance' && ids.includes(id)
          ? instanceOf(metaData.get('imagePlaneModule', id))
          : undefined;
      metaData.addProvider(provider);
      ids.forEach((id) => calibrations.add(id, { type: USER, scale: 2 }));
      createMask('one', pick(ids, [1]), square);
      createMask('all', ids, square);
      try {
        const volumes = [];
        for (const id of ['one', 'all']) {
          const { volume } = await measure(id);
          volumes.push(`${volume.value} ${volume.unit}`);
        }
        return volumes;
      } finally {
        metaData.removeProvider(provider);
      }
    }
    const placed = (plane) => ({
      ImagePositionPatient: plane.imagePositionPatient,
      ImageOrientationPatient: plane.imageOrientationPatient,
    });

    it('takes the depth from the positions that the file states', async () => {
      // 4 voxels of 0.5 x 0.5 mm on each slice.
      expect(await volumeWith(placed)).toEqual(['2.5 mm³', '10 mm³']);
    });

    it.each([
      [
        'states no position',
        () => ({ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }),
      ],
      ['states no orientation', () => ({ ImagePositionPatient: [0, 0, 0] })],
      [
        'has frames that got a position',
        (plane) => ({ ...placed(plane), NumberOfFrames: 4 }),
      ],
      ['is not known', () => undefined],
    ])(
      'takes the stated thickness when the file %s',
      async (_name, instanceOf) => {
        expect(await volumeWith(instanceOf)).toEqual(['5 mm³', '20 mm³']);
      }
    );
  });

  // One slice cannot have other pixels than the slices next to it, and the same
  // tissue has one volume, whichever slices have a mask image.
  it.each([
    ['a scale', { type: USER, scale: 2 }],
    ['a mark as uncalibrated', { type: UNCALIBRATED }],
  ])('one slice of a series with %s changes no volume', async (_name, mark) => {
    const ids = await createSeries('ct', EVEN, { spacing: [0.5, 2] });
    calibrations.add(ids[2], mark);
    const onSlices = (i, j, id) =>
      pick(ids, [2, 3]).includes(id) ? square(i, j) : 0;
    createMask('full', ids, onSlices);
    createMask('partial', pick(ids, [2, 3]), onSlices);
    createMask('alone', pick(ids, [2]), onSlices);
    const volumes = [];
    for (const id of ['full', 'partial', 'alone']) {
      const { volume } = await measure(id);
      volumes.push(`${volume.value} ${volume.unit}`);
    }
    expect(volumes).toEqual(['24 mm³', '24 mm³', '12 mm³']);
  });

  it('one slice of a series without a pixel spacing gives that slice a size', async () => {
    const plane = { hasPixelSpacing: false };
    const ids = await createSeries('ct', EVEN, { plane });
    calibrations.add(ids[2], { type: USER, scale: 2 });
    createMask('alone', pick(ids, [2]), square);
    createMask('partial', pick(ids, [2, 3]), square);
    expect((await measure('alone')).volume).toMatchObject({
      value: 3,
      unit: 'mm³',
    });
    expect((await measure('partial')).volume).toMatchObject({
      value: 8,
      unit: 'voxels',
    });
  });
});

it.each([1, 6])(
  'measures a volume that an application made, of %s slices',
  async (count) => {
    const size = 16 * 16 * count;
    const geometry = {
      dimensions: [16, 16, count],
      spacing: [0.5, 0.5, 2],
      origin: [3, 4, 5],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: { FrameOfReferenceUID: 'frame' },
    };
    const labels = new Uint8Array(size);
    for (const i of [68, 69, 84, 85]) labels[i] = 1;
    volumeLoader.createLocalVolume('source', {
      ...geometry,
      scalarData: new Float32Array(size).fill(5),
    });
    volumeLoader.createLocalVolume('labels', {
      ...geometry,
      scalarData: labels,
      referencedVolumeId: 'source',
    });
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: { volumeId: 'labels', referencedVolumeId: 'source' },
        },
      },
    ]);
    const { volume, mean } = await measure('seg');
    expect(`${volume.value} ${volume.unit}`).toBe('2 mm³');
    // Nothing says what the values are.
    expect(`${mean.value} ${mean.unit}`).toBe('5 ');
  }
);
