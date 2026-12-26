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
  createDynamicPet,
  createMask,
  createMaskVolume,
  createSeries,
  evictImage,
  measure,
  randomFrom,
  square,
} from './statisticsSetup';
import { computeMetabolicStats } from '../src/utilities/segmentation/computeMetabolicStats';

const total = (segmentationIds, options = {}) =>
  computeMetabolicStats({ segmentationIds, segmentIndex: 1, ...options });
const PET = { modality: 'PT', spacing: [2, 4] };
const sliceOf = (id) => Number(id.split(':').pop());

/** A box of voxels, [first, end) along each axis. */
const box =
  ([i0, i1], [j0, j1], [k0, k1]) =>
  (i, j, id) =>
    i >= i0 &&
    i < i1 &&
    j >= j0 &&
    j < j1 &&
    sliceOf(id) >= k0 &&
    sliceOf(id) < k1
      ? 1
      : 0;

/** The totals by their definition, over a set of voxels. No library code. */
function expected(lesions, imageIds, depths, value, [x, y] = PET.spacing) {
  let tmtv = 0;
  let tlg = 0;
  imageIds.forEach((id, k) => {
    for (let j = 0; j < 16; j++)
      for (let i = 0; i < 16; i++)
        if (lesions.some((lesion) => lesion(i, j, id))) {
          tmtv += (x * y * depths[k]) / 1000;
          tlg += (value(k, i, j) * x * y * depths[k]) / 1000;
        }
  });
  return { tmtv, tlg };
}

function expectTotals(result, { tmtv, tlg }) {
  expect(result.tmtv).toBeCloseTo(tmtv, 9);
  expect(result.tlg).toBeCloseTo(tlg, 8);
}

describe('the totals of lesions on an irregular PET', () => {
  // 3 mm slices, of which three are missing around those at 15 and 21 mm. Then
  // the series goes on with 5 mm slices.
  const positions = [0, 3, 6, 9, 15, 21, 27, 30, 33, 38, 43, 48];
  const depths = [3, 3, 3, 3, 3, 3, 3, 3, 3, 5, 5, 5];
  const value = (k, i, j) => 1 + k + ((i * 7 + j * 3) % 5);
  const options = {
    ...PET,
    value,
    plane: (k) => ({ sliceThickness: k < 9 ? 3 : 5 }),
  };
  // The second one overlaps the first, and the third lies on the lone slices.
  const lesions = {
    liver: box([2, 6], [2, 6], [0, 4]),
    node: box([4, 9], [3, 7], [2, 6]),
    lone: box([10, 13], [10, 12], [4, 7]),
    bone: box([1, 3], [11, 14], [8, 12]),
  };
  const names = Object.keys(lesions);
  const layouts = {
    'images only': (ids) => {
      for (const name of names) createMask(name, ids, lesions[name]);
    },
    'images beside the loaded volume': async (ids) => {
      await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
      for (const name of names)
        createMask(name, ids, lesions[name], {
          referencedVolumeId: 'pet-volume',
        });
    },
    'images for the slices of each lesion only': (ids) => {
      for (const name of names) {
        const own = ids.filter((id) =>
          Array.from({ length: 256 }).some((_, n) =>
            lesions[name](n % 16, n >> 4, id)
          )
        );
        createMask(name, own, lesions[name]);
      }
    },
    'mask volumes': async (ids) => {
      await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
      for (const name of names)
        createMaskVolume(name, 'pet-volume', lesions[name]);
    },
    'a mask volume, a full mask and partial masks': async (ids) => {
      await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
      createMaskVolume('liver', 'pet-volume', lesions.liver);
      createMask('node', ids, lesions.node);
      createMask('lone', ids.slice(4, 7), lesions.lone, {
        referencedVolumeId: 'pet-volume',
      });
      createMask('bone', ids.slice(8).reverse(), lesions.bone);
    },
  };

  it.each(Object.keys(layouts))('are right with %s', async (layout) => {
    const ids = await createSeries('pet', positions, options);
    await layouts[layout](ids);
    const all = Object.values(lesions);
    expectTotals(await total(names), expected(all, ids, depths, value));
    // Neither the order nor a repeated name matters.
    expectTotals(
      await total([...names].reverse().concat('node')),
      expected(all, ids, depths, value)
    );
    // Each lesion on its own is what its statistics say, in mm³.
    for (const name of names) {
      const stats = await measure(name);
      const { volume, lesionGlycolysis } = stats;
      expect(stats).not.toHaveProperty('integral');
      const own = await total([name]);
      expect(volume.unit).toBe('mm³');
      expectTotals(own, {
        tmtv: volume.value / 1000,
        tlg: lesionGlycolysis.value / 1000,
      });
      expectTotals(own, expected([lesions[name]], ids, depths, value));
    }
  });

  it('count the voxels of an overlap once', async () => {
    const ids = await createSeries('pet', positions, options);
    layouts['images only'](ids);
    const [liver, node, both] = [
      await total(['liver']),
      await total(['node']),
      await total(['liver', 'node']),
    ];
    const shared = expected(
      [(...at) => lesions.liver(...at) && lesions.node(...at)],
      ids,
      depths,
      value
    );
    expect(shared.tmtv).toBeGreaterThan(0);
    expectTotals(both, {
      tmtv: liver.tmtv + node.tmtv - shared.tmtv,
      tlg: liver.tlg + node.tlg - shared.tlg,
    });
  });

  it('are right on random series, lesions and layouts', async () => {
    const random = randomFrom(92);
    const upTo = (n) => Math.floor(random() * n);
    for (let run = 0; run < 40; run++) {
      const step = [2, 3.27, 5][upTo(3)];
      const kept = Array.from({ length: 16 }, (_, k) => k).filter(
        (k) => k < 2 || random() > 0.35
      );
      const ids = await createSeries(
        `pet${run}`,
        kept.map((k) => k * step),
        { ...PET, value, plane: { spacingBetweenSlices: step } }
      );
      const own = Array.from({ length: 1 + upTo(4) }, () => {
        const [i, j, k] = [upTo(12), upTo(12), upTo(ids.length)];
        return box(
          [i, i + 1 + upTo(6)],
          [j, j + 1 + upTo(6)],
          [k, k + 1 + upTo(6)]
        );
      });
      const volumeId = `volume${run}`;
      const hasVolume = random() < 0.5;
      if (hasVolume)
        await volumeLoader.createAndCacheVolumeFromImages(volumeId, [...ids]);
      own.forEach((lesion, n) => {
        const id = `${run}-${n}`;
        const layout = upTo(3);
        if (hasVolume && layout === 0) createMaskVolume(id, volumeId, lesion);
        else {
          const sources = ids.filter(
            (source) =>
              layout === 1 ||
              lesion(upTo(16), upTo(16), source) ||
              random() < 0.9
          );
          // A slice without a mask image has no voxels of the lesion.
          own[n] = (i, j, source) =>
            sources.includes(source) && lesion(i, j, source);
          createMask(id, sources, lesion);
        }
      });
      expectTotals(
        await total(own.map((_, n) => `${run}-${n}`)),
        expected(own, ids, new Array(ids.length).fill(step), value)
      );
    }
  });
});

describe('the totals on an even PET', () => {
  const EVEN = [0, 3, 6, 9, 12, 15];
  const value = (k) => k + 1;

  it('are the same with a full mask and a partial one', async () => {
    const ids = await createSeries('pet', EVEN, { ...PET, value });
    await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
    const lesion = box([4, 6], [4, 6], [1, 3]);
    const data = { referencedVolumeId: 'pet-volume' };
    createMask('full', ids, lesion, data);
    createMask('partial', ids.slice(1, 3), lesion, data);
    const totals = expected([lesion], ids, new Array(6).fill(3), value);
    for (const names of [['full'], ['partial'], ['full', 'partial']])
      expectTotals(await total(names), totals);
  });

  it('join a mask that names the volume and one that does not', async () => {
    const ids = await createSeries('pet', EVEN, { ...PET, value });
    await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
    createMask('a', ids, square, { referencedVolumeId: 'pet-volume' });
    createMask('b', ids, square);
    expectTotals(
      await total(['a', 'b']),
      expected([square], ids, new Array(6).fill(3), value)
    );
  });

  it('are 0 without voxels', async () => {
    const ids = await createSeries('pet', EVEN, PET);
    createMask('all', ids, () => 0);
    createMask('some', ids.slice(0, 2), () => 0);
    expect(await total(['all'])).toEqual({ tmtv: 0, tlg: 0 });
    expect(await total(['some'])).toEqual({ tmtv: 0, tlg: 0 });
  });
});

describe('the totals need a size in mm', () => {
  it('and take the thickness of a single image', async () => {
    const plane = { sliceThickness: 5 };
    const ids = await createSeries('pet', [0], { ...PET, plane });
    createMask('seg', ids, square);
    expectTotals(await total(['seg']), {
      tmtv: (4 * 2 * 4 * 5) / 1000,
      tlg: (4 * 2 * 4 * 5 * 10) / 1000,
    });
  });

  it('and the calibration of a single image', async () => {
    const { calibratedPixelSpacingMetadataProvider: calibrations } = utilities;
    metaData.addProvider(calibrations.get);
    try {
      const plane = { sliceThickness: 5 };
      const ids = await createSeries('pet', [0], { ...PET, plane });
      calibrations.add(ids[0], {
        type: Enums.CalibrationTypes.USER,
        scale: 2,
      });
      createMask('seg', ids, square);
      const { volume } = await measure('seg');
      expect(volume.value).toBeCloseTo((4 * 2 * 4 * 5) / 4);
      expect((await total(['seg'])).tmtv).toBeCloseTo(volume.value / 1000);
    } finally {
      calibrations.clear();
      metaData.removeProvider(calibrations.get);
    }
  });

  it.each([
    ['a single image without a thickness', [0], {}],
    [
      'a single image without a pixel spacing',
      [0],
      { sliceThickness: 3, hasPixelSpacing: false },
    ],
    ['an even series without one', [0, 3, 6], { hasPixelSpacing: false }],
    ['an uneven series without one', [0, 3, 9], { hasPixelSpacing: false }],
  ])('and reject for %s', async (_name, positions, plane) => {
    const ids = await createSeries('pet', positions, { ...PET, plane });
    createMask('seg', ids, square);
    await expect(total(['seg'])).rejects.toThrow(/in mm/);
    expect((await measure('seg')).volume.unit).toBe('voxels');
  });
});

describe('the glycolysis needs a PET in SUV', () => {
  const lesion = box([4, 6], [4, 6], [1, 3]);

  describe.each([
    ['even', [0, 3, 6, 9]],
    ['uneven', [0, 3, 6, 15]],
  ])('over %s slices', (_name, positions) => {
    const totalWith = async (suvbw, modality = 'PT') => {
      const options = { ...PET, modality, value: () => 7, suvbw };
      const ids = await createSeries('pet', positions, options);
      createMask('seg', ids, lesion);
      return total(['seg']);
    };
    const tmtv = (8 * 2 * 4 * 3) / 1000;

    it.each([
      ['no factor', null],
      ['a factor of 0', 0],
      ['a factor of Infinity', Infinity],
      ['no factor for one slice of the lesion', (k) => (k === 2 ? 0 : 1)],
      ['no factor for the first slice of it', (k) => (k === 1 ? 0 : 1)],
    ])('is undefined with %s', async (_factor, suvbw) => {
      const totals = await totalWith(suvbw);
      expect(totals.tmtv).toBeCloseTo(tmtv, 9);
      expect(totals.tlg).toBeUndefined();
    });

    it('does not ask for factors away from the lesion', async () => {
      const totals = await totalWith((k) => (k === 1 || k === 2 ? 1 : 0));
      expectTotals(totals, { tmtv, tlg: 7 * tmtv });
    });

    it('stays as it was for images that are no PET', async () => {
      expectTotals(await totalWith(null, 'MR'), { tmtv, tlg: 7 * tmtv });
    });
  });
});

describe('the totals use the values of the images', () => {
  const PLACES = [
    ['an even series', [0, 3, 6, 9]],
    ['a series with a missing slice', [0, 3, 6, 12]],
  ];
  const setup = async (positions) => {
    const options = { ...PET, value: () => 10 };
    const ids = await createSeries('pet', positions, options);
    await volumeLoader.createAndCacheVolumeFromImages('pet-volume', ids);
    createMask('seg', ids, square, { referencedVolumeId: 'pet-volume' });
    return ids;
  };

  it.each(PLACES)('and load an image of %s', async (_name, positions) => {
    const ids = await setup(positions);
    evictImage(ids[2]);
    const tmtv = (16 * 2 * 4 * 3) / 1000;
    expectTotals(await total(['seg']), { tmtv, tlg: 10 * tmtv });
    expect(cache.getImage(ids[2])).toBeDefined();
  });

  it.each(PLACES)(
    'and reject when an image of %s does not load',
    async (_name, positions) => {
      const ids = await setup(positions);
      evictImage(ids[2]);
      breakImage(ids[2]);
      await expect(total(['seg'])).rejects.toThrow(/no file/);
    }
  );
});

it('the totals reject when an image leaves while they wait for another one', async () => {
  const ids = await createSeries('pet', [0, 3, 6, 9], PET);
  const { voxelManager } = await volumeLoader.createAndCacheVolumeFromImages(
    'pet-volume',
    ids
  );
  createMask('seg', ids, square, { referencedVolumeId: 'pet-volume' });
  evictImage(ids[1]);
  voxelManager.invalidateSlice(1);
  const asked = total(['seg']);
  evictImage(ids[2]);
  voxelManager.invalidateSlice(2);
  await expect(asked).rejects.toThrow(
    `The image ${ids[2]} under the segmentation is not in the cache`
  );
});

describe('the totals of a 4D PET', () => {
  const HOLE = { 2: [2] };
  const voxels = (count, value) => {
    const tmtv = (count * 2) / 1000;
    return { tmtv, tlg: value * tmtv };
  };
  const POSITIONS = [0, 2, 4, 6];

  it.each([
    ['for all slices', [0, 1, 2, 3], 16, 12],
    ['for some slices', [1, 2], 8, 4],
  ])(
    'leave out a slice that the phase does not have, with a shared mask %s',
    async (_name, slices, first, second) => {
      const { volume, groups } = await createDynamicPet(POSITIONS, HOLE);
      const sources = slices.map((k) => groups[0][k]);
      createMask('seg', sources, square, { referencedVolumeId: 'pet-volume' });
      expectTotals(await total(['seg']), voxels(first, 100));
      volume.dimensionGroupNumber = 2;
      expectTotals(await total(['seg']), voxels(second, 200));
    }
  );

  it('count only the masks of the phase on display', async () => {
    const { volume, groups } = await createDynamicPet(POSITIONS, HOLE);
    createMask('seg', groups.flat().filter(Boolean), square, {
      referencedVolumeId: 'pet-volume',
    });
    expectTotals(await total(['seg']), voxels(16, 100));
    volume.dimensionGroupNumber = 2;
    expectTotals(await total(['seg']), voxels(12, 200));
  });

  it('keep the phase that was on display when they load an image', async () => {
    const { volume, groups } = await createDynamicPet(POSITIONS);
    createMask('seg', groups[0], square, { referencedVolumeId: 'pet-volume' });
    evictImage(groups[0][1]);
    const totals = total(['seg']);
    volume.dimensionGroupNumber = 2;
    expectTotals(await totals, voxels(16, 100));
  });

  it('reject masks on two phases of the images', async () => {
    const positions = [0, 2, 6, 0, 2, 6];
    const phases = [1, 1, 1, 2, 2, 2];
    const ids = await createSeries('pet', positions, { ...PET, phases });
    createMask('one', ids.slice(0, 3), square);
    createMask('two', ids.slice(3), square);
    await expect(total(['one', 'two'])).rejects.toThrow(/same source/);
  });
});

describe('the totals reject masks on two series', () => {
  it.each([
    ['at the same positions', [0, 3, 6]],
    ['at other positions', [1, 4, 7]],
    ['with a missing slice', [100, 103, 109]],
  ])('%s', async (_name, positions) => {
    const first = await createSeries('one', [0, 3, 6], PET);
    const second = await createSeries('two', positions, PET);
    createMask('a', first, square);
    createMask('b', second, square);
    createMask('c', first.slice(0, 2), square);
    await expect(total(['a', 'b'])).rejects.toThrow(/same (source|grid)/);
    await expect(total(['c', 'b'])).rejects.toThrow(/same source/);
  });
});
