import {
  cache,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';

jest.mock('comlink', () => ({
  ...jest.requireActual('comlink'),
  expose: (worker) => (globalThis.mockComputeWorker = worker),
}));

import {
  createMask,
  createMaskVolume,
  createSeries,
  measure,
  square,
} from './statisticsSetup';
import AnnotationTool from '../src/tools/base/AnnotationTool';
import { computeMetabolicStats } from '../src/utilities/segmentation/computeMetabolicStats';
import { getPixelValueUnits } from '../src/utilities/getPixelValueUnits';
import { isViewportPreScaled } from '../src/utilities/viewport/isViewportPreScaled';

// A unit is a claim about the values. It needs a source that states it: what the
// loader did to the pixels, or what an application says of a volume it made.
// Without one the values stay, and the SUV peak and the glycolysis are left out.

const total = (id = 'seg') =>
  computeMetabolicStats({ segmentationIds: [id], segmentIndex: 1 });
const VALUED = ['mean', 'max', 'min', 'stdDev', 'median'];

/** The units of the values of a segment, one when all of them agree. */
const unitsOf = (stats) => [...new Set(VALUED.map((name) => stats[name].unit))];

function expectNoSuv(stats, totals, { unit, volume, mean }) {
  expect(unitsOf(stats)).toEqual([unit]);
  expect(stats.mean.value).toBeCloseTo(mean, 6);
  expect(stats.volume).toMatchObject({ value: volume, unit: 'mm³' });
  for (const name of ['peakValue', 'peakPoint', 'lesionGlycolysis']) {
    expect(stats[name]).toBeUndefined();
    expect(stats.array.map((stat) => stat.name)).not.toContain(name);
  }
  expect(totals.tmtv).toBeCloseTo(volume / 1000, 9);
  expect(totals.tlg).toBeUndefined();
}

function expectSuv(stats, totals, { volume, mean }) {
  expect(unitsOf(stats)).toEqual(['SUV']);
  expect(stats.mean.value).toBeCloseTo(mean, 6);
  expect(stats.volume).toMatchObject({ value: volume, unit: 'mm³' });
  expect(stats.peakValue).toMatchObject({ name: 'peakValue', unit: 'SUV' });
  expect(stats.peakPoint).toMatchObject({ name: 'peakLPS', unit: null });
  expect(stats.peakPoint.value).toHaveLength(3);
  expect(stats.lesionGlycolysis.unit).toBe('mm³·SUV');
  expect(stats.lesionGlycolysis.value).toBeCloseTo(mean * volume, 4);
  for (const name of ['peakValue', 'peakPoint', 'lesionGlycolysis'])
    expect(stats.array).toContain(stats[name]);
  expect(totals.tmtv).toBeCloseTo(volume / 1000, 9);
  expect(totals.tlg).toBeCloseTo((mean * volume) / 1000, 6);
}

describe('a PET volume that an application made', () => {
  const SPACING = [2, 2, 3];
  const COUNT = 6;
  const VOXEL = 2 * 2 * 3;
  const PT = { FrameOfReferenceUID: 'frame', Modality: 'PT' };

  /** The value of slice k is k + 1. */
  function createVolume({ metadata = PT, scaling, spacing = SPACING } = {}) {
    const scalarData = new Float32Array(256 * COUNT);
    for (let k = 0; k < COUNT; k++)
      scalarData.fill(k + 1, 256 * k, 256 * (k + 1));
    const volume = volumeLoader.createLocalVolume('made', {
      dimensions: [16, 16, COUNT],
      spacing,
      origin: [-10, 5, 40],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata,
      scalarData,
    });
    if (scaling) volume.scaling = scaling;
    return volume;
  }

  // The lesion lies on slices 2 and 3, with 4 voxels on each.
  const lesion = (i, j, id) => (/_slice_[23]$/.test(id) ? square(i, j) : 0);
  const masks = {
    'a mask volume': () => createMaskVolume('seg', 'made', lesion),
    'mask images on every slice': ({ imageIds }) =>
      createMask('seg', imageIds, lesion, { referencedVolumeId: 'made' }),
    'mask images on the slices of the lesion': ({ imageIds }) =>
      createMask('seg', imageIds.slice(2, 4), lesion, {
        referencedVolumeId: 'made',
      }),
    'mask images that do not name the volume': ({ imageIds }) =>
      createMask('seg', imageIds.slice(2, 4), lesion),
  };
  const expected = { volume: 8 * VOXEL, mean: 3.5 };

  describe.each(Object.keys(masks))('under %s', (layout) => {
    it.each([
      ['says nothing of its values', undefined, 'raw'],
      ['has a factor of 0', { PT: { suvbw: 0 } }, 'unknown'],
      ['has a factor of Infinity', { PT: { suvbw: Infinity } }, 'unknown'],
    ])('has no glycolysis when it %s', async (_name, scaling, unit) => {
      masks[layout](createVolume({ scaling }));
      expectNoSuv(await measure('seg'), await total(), { ...expected, unit });
    });

    it('is in SUV when its scaling says so', async () => {
      masks[layout](createVolume({ scaling: { PT: { suvbw: 0.01 } } }));
      expectSuv(await measure('seg'), await total(), expected);
    });
  });

  it.each([
    ['nothing', undefined],
    ['a factor', { PT: { suvbw: 0.01 } }],
    ['a factor of 0', { PT: { suvbw: 0 } }],
    ['another kind of SUV', { PT: { suvbwToSuvlbm: 0.8 } }],
  ])('has the unit of an ROI when it states %s', async (_name, scaling) => {
    const { volumeId } = createVolume({ scaling });
    createMaskVolume('seg', 'made', lesion);
    const viewport = { getImageData: () => undefined };
    const target = `volumeId:${volumeId}`;
    jest
      .spyOn(utilities, 'getScalingDescriptor')
      .mockReturnValue({ isPreScaled: !!scaling });
    expect(unitsOf(await measure('seg'))).toEqual([
      getPixelValueUnits('PT', '', {
        isPreScaled: isViewportPreScaled(viewport, target),
        isSuvScaled: AnnotationTool.isSuvScaled(viewport, target),
      }),
    ]);
  });

  // Not a PET as far as anybody knows, so the total stays the plain sum.
  it.each([
    ['a CT', { ...PT, Modality: 'CT' }, 'HU'],
    ['an MR', { ...PT, Modality: 'MR' }, ''],
    ['an unknown modality', { FrameOfReferenceUID: 'frame' }, ''],
  ])('keeps the sum for %s', async (_name, metadata, unit) => {
    createVolume({ metadata });
    createMaskVolume('seg', 'made', lesion);
    const stats = await measure('seg');
    expect(unitsOf(stats)).toEqual([unit]);
    expect(stats.peakValue).toBeUndefined();
    expect((await total()).tlg).toBeCloseTo((3.5 * 8 * VOXEL) / 1000, 9);
  });

  it('measures a single slice with equal sides in mm', async () => {
    const { volumeId } = volumeLoader.createLocalVolume('cubic', {
      dimensions: [16, 16, 1],
      spacing: [0.5, 0.5, 0.5],
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: PT,
      scalarData: new Float32Array(256).fill(2),
    });
    createMaskVolume('seg', volumeId, square);
    expectNoSuv(await measure('seg'), await total(), {
      unit: 'raw',
      volume: 4 * 0.125,
      mean: 2,
    });
  });
});

it('images that an application made have the unit that they state', async () => {
  const ids = [0, 1, 2].map((k) => {
    imageLoader.createAndCacheLocalImage(`made:${k}`, {
      dimensions: [16, 16],
      spacing: [2, 2],
      origin: [0, 0, 3 * k],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
      scalarData: new Float32Array(256).fill(6),
    });
    return `made:${k}`;
  });
  const expected = { volume: 12 * 2 * 2 * 3, mean: 6 };
  createMask('seg', ids, square);

  // Nothing says that this is a PET.
  expect(unitsOf(await measure('seg'))).toEqual(['']);

  const provider = (type, id) =>
    type === 'generalSeriesModule' && ids.includes(id)
      ? { modality: 'PT', seriesInstanceUID: 'made' }
      : undefined;
  metaData.addProvider(provider, 20000);
  try {
    expectNoSuv(await measure('seg'), await total(), {
      ...expected,
      unit: 'raw',
    });
    for (const id of ids)
      cache.getImage(id).preScale = {
        enabled: true,
        scaled: true,
        scalingParameters: { suvbw: 0.01 },
      };
    expectSuv(await measure('seg'), await total(), expected);
  } finally {
    metaData.removeProvider(provider);
  }
});

describe.each([
  ['an even series', [0, 3, 6, 9]],
  ['a series with a missing slice', [0, 3, 6, 12]],
])('the factor of a PET counts when the loader used it, in %s', (_, places) => {
  const expected = { volume: 16 * 3, mean: 8 };
  /** Registers another scaling module, once the images are loaded. */
  async function withLateModule(suvbw, module, run) {
    const ids = await createSeries('pet', places, {
      modality: 'PT',
      value: () => 8,
      suvbw,
    });
    const provider = (type, id) =>
      type === 'scalingModule' && ids.includes(id) ? module : undefined;
    createMask('seg', ids, square);
    metaData.addProvider(provider, 20000);
    try {
      await run(AnnotationTool.isSuvScaled({}, `imageId:${ids[0]}`));
    } finally {
      metaData.removeProvider(provider);
    }
  }

  it('and not when it comes after the pixels', () =>
    withLateModule(null, { suvbw: 0.0003 }, async (isRoiInSuv) => {
      expect(isRoiInSuv).toBe(false);
      expectNoSuv(await measure('seg'), await total(), {
        ...expected,
        unit: 'BQML',
      });
    }));

  it('and still does when the metadata lost it', () =>
    withLateModule(0.0003, {}, async (isRoiInSuv) => {
      expect(isRoiInSuv).toBe(true);
      expectSuv(await measure('seg'), await total(), expected);
    }));
});
