import { Enums, metaData, utilities, volumeLoader } from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  createMask,
  createSeries,
  hideMetadataUntilLoaded,
  measure,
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
    const { count, volume } = await measure('seg');
    expect(count.value).toBe(0);
    expect(`${volume.value} ${volume.unit}`).toBe('0 mm³');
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
});
