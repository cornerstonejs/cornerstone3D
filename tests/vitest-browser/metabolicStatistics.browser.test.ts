import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  imageLoader,
  metaData,
  volumeLoader,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { Enums, segmentation, utilities } from '@cornerstonejs/tools';
import { renderAndWait, setupTools, type ToolsContext } from './harness';
import { addPart10File, initPart10, PART10_SIZE } from './harness/part10Series';

// A PET report as an application makes it: one segmentation for each lesion, the
// statistics of its live segment, and the totals of all lesions. The PET is a
// set of real Part 10 files of which some never arrived. The loader, the
// metadata and the compute worker are the real ones.

const { computeMetabolicStats, getUniqueSegmentIndices } =
  utilities.segmentation;
const PIXEL = [2, 4];
const SUV = 0.01;
const SLOPE = 0.5;
// 3 mm slices. The one at 15 mm has lost both neighbours, and from 27 mm on the
// scan has 5 mm slices.
const POSITIONS = [0, 3, 6, 9, 15, 21, 24, 27, 32, 37];
const DEPTHS = [3, 3, 3, 3, 3, 3, 3, 3, 5, 5];
const GREYS = POSITIONS.map((_, k) => 1000 + 200 * k);
const suvOf = (k: number) => GREYS[k] * SLOPE * SUV;

/** Columns, rows and slices of a box, [first, end). */
type Box = [[number, number], [number, number], [number, number]];
const LESIONS: Record<string, Box> = {
  liver: [
    [4, 10],
    [4, 10],
    [1, 4],
  ],
  // Overlaps the liver lesion, and has the lone slice.
  node: [
    [8, 14],
    [6, 9],
    [3, 5],
  ],
  // Crosses from the 3 mm slices to those of 5 mm.
  bone: [
    [20, 22],
    [20, 24],
    [6, 9],
  ],
};
const NAMES = Object.keys(LESIONS);

const inBox = ([x, y, z]: Box, i: number, j: number, k: number) =>
  i >= x[0] && i < x[1] && j >= y[0] && j < y[1] && k >= z[0] && k < z[1];

/** The totals in mL and SUV·mL by their definition. */
function expectedOf(names: string[]) {
  let [tmtv, tlg, count] = [0, 0, 0];
  DEPTHS.forEach((depth, k) => {
    for (let j = 0; j < PART10_SIZE; j++)
      for (let i = 0; i < PART10_SIZE; i++)
        if (names.some((name) => inBox(LESIONS[name], i, j, k))) {
          const volume = (PIXEL[0] * PIXEL[1] * depth) / 1000;
          tmtv += volume;
          tlg += volume * suvOf(k);
          count++;
        }
  });
  return { tmtv, tlg, count };
}

let ctx: ToolsContext | undefined;
let forgetFiles: () => void;
let imageIds: string[];
let factors: Map<string, number>;
const provider = (type: string, imageId: string) =>
  type === 'scalingModule' && factors.has(imageId)
    ? { suvbw: factors.get(imageId) }
    : undefined;

beforeEach(() => {
  factors = new Map();
  metaData.addProvider(provider, 20000);
});

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  displaySetRegistry.remove('pet');
  metaData.removeProvider(provider);
  forgetFiles?.();
});

/** Opens the PET in a pane, which loads only the image that it shows. */
async function open(factorOf: (k: number) => number | undefined = () => SUV) {
  ctx = await setupTools({
    tools: [],
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  forgetFiles = initPart10();
  imageIds = POSITIONS.map((z, k) =>
    addPart10File(
      {
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.128',
        Modality: 'PT',
        Units: 'BQML',
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        ImagePositionPatient: [-30, 12, z - 400],
        InstanceNumber: k + 1,
        PixelSpacing: [PIXEL[1], PIXEL[0]],
        SliceThickness: k < 8 ? 3 : 5,
        RescaleSlope: SLOPE,
      },
      [GREYS[k]]
    )
  );
  imageIds.forEach((id, k) => {
    const factor = factorOf(k);
    if (factor !== undefined) factors.set(id, factor);
  });
  displaySetRegistry.add('pet', { imageIds });
  const viewport = ctx.viewport as PlanarViewport;
  await viewport.setDisplaySets({ displaySetId: 'pet' });
  await renderAndWait(ctx.element, viewport);
  return viewport;
}

const load = (ids: string[]) =>
  Promise.all(ids.map((id) => imageLoader.loadAndCacheImage(id)));

function addLesion(name: string, references: string[], volumeId?: string) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(references);
  images.forEach((image, index) => {
    const k = imageIds.indexOf(references[index]);
    for (let j = 0; j < PART10_SIZE; j++)
      for (let i = 0; i < PART10_SIZE; i++)
        if (inBox(LESIONS[name], i, j, k))
          image.voxelManager.setAtIndex(j * PART10_SIZE + i, 1);
  });
  segmentation.addSegmentations([
    {
      segmentationId: name,
      segments: { 1: { label: name } },
      source: { displaySetId: 'pet' },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: references,
          ...(volumeId && { referencedVolumeId: volumeId }),
        },
      },
    },
  ]);
}

const statisticsOf = (name: string) =>
  segmentation.get(name).segment(1).computeStatistics();
const totalsOf = (names: string[]) =>
  computeMetabolicStats({ segmentationIds: names, segmentIndex: 1 });

describe('a report on a PET with missing slices', () => {
  const layouts: Record<string, () => Promise<void>> = {
    'masks on all images': async () => {
      await load(imageIds);
      NAMES.forEach((name) => addLesion(name, imageIds));
    },
    'masks beside the loaded volume': async () => {
      await load(imageIds);
      await volumeLoader.createAndCacheVolumeFromImages('pet-volume', imageIds);
      NAMES.forEach((name) => addLesion(name, imageIds, 'pet-volume'));
    },
    // The headers of the other files are not known yet.
    'masks on the images of each lesion, the only files loaded': async () => {
      for (const name of NAMES) {
        const [first, end] = LESIONS[name][2];
        const own = imageIds.slice(first, end);
        await load(own);
        addLesion(name, own);
      }
    },
  };

  test.each(Object.keys(layouts))(
    'has the right sizes with %s',
    async (layout) => {
      await open();
      await layouts[layout]();
      expect(NAMES.every((id) => getUniqueSegmentIndices(id).includes(1))).toBe(
        true
      );
      for (const name of NAMES) {
        const { tmtv, tlg, count } = expectedOf([name]);
        const stats = await statisticsOf(name);
        expect(stats.count.value).toBe(count);
        expect(stats.volume.unit).toBe('mm³');
        expect(stats.volume.value / 1000).toBeCloseTo(tmtv, 6);
        expect(stats.mean.unit).toBe('SUV');
        expect(stats.lesionGlycolysis.unit).toBe('mm³·SUV');
        expect(stats.lesionGlycolysis.value / 1000).toBeCloseTo(tlg, 5);
        expect(stats).not.toHaveProperty('integral');
        const own = await totalsOf([name]);
        expect(own.tmtv).toBeCloseTo(tmtv, 6);
        expect(own.tlg).toBeCloseTo(tlg, 5);
      }
      const totals = await totalsOf(NAMES);
      const { tmtv, tlg } = expectedOf(NAMES);
      expect(totals.tmtv).toBeCloseTo(tmtv, 6);
      expect(totals.tlg).toBeCloseTo(tlg, 5);
      // The two lesions that overlap share 6 voxels.
      const sum = NAMES.reduce((all, name) => all + expectedOf([name]).tmtv, 0);
      expect(sum - totals.tmtv).toBeCloseTo((6 * 2 * 4 * 3) / 1000, 6);
    }
  );

  test('has the same totals when a file left the cache', async () => {
    await open();
    await load(imageIds);
    await volumeLoader.createAndCacheVolumeFromImages('pet-volume', imageIds);
    NAMES.forEach((name) => addLesion(name, imageIds, 'pet-volume'));
    cache.removeImageLoadObject(imageIds[2], { force: true });
    const totals = await totalsOf(NAMES);
    const { tmtv, tlg } = expectedOf(NAMES);
    expect(totals.tmtv).toBeCloseTo(tmtv, 6);
    expect(totals.tlg).toBeCloseTo(tlg, 5);
  });

  test.each([
    ['any file', () => undefined, 'BQML'],
    [
      'one file under a lesion',
      (k: number) => (k === 2 ? undefined : SUV),
      'unknown',
    ],
  ])(
    'has volumes but no glycolysis without a factor for %s',
    async (_name, factorOf, unit) => {
      await open(factorOf);
      await load(imageIds);
      NAMES.forEach((name) => addLesion(name, imageIds));
      const { volume, mean, lesionGlycolysis, peakValue } =
        await statisticsOf('liver');
      expect(volume.value / 1000).toBeCloseTo(expectedOf(['liver']).tmtv, 6);
      expect(mean.unit).toBe(unit);
      expect(lesionGlycolysis).toBeUndefined();
      expect(peakValue).toBeUndefined();
      const totals = await totalsOf(NAMES);
      expect(totals.tmtv).toBeCloseTo(expectedOf(NAMES).tmtv, 6);
      expect(totals.tlg).toBeUndefined();
    }
  );
});
