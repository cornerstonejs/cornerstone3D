import { afterEach, expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import { Enums, segmentation } from '@cornerstonejs/tools';
import { renderAndWait, setupTools, type ToolsContext } from './harness';

// Where the SUV peak of a segment lies, through the public API, with real panes
// and the real compute worker. One voxel alone is the hottest, and the next
// ones are in a warm lesion elsewhere. A regular volume gives the best sphere of
// the ten hottest voxels. Images that make no volume give the sphere around the
// hottest one (review finding 17). `getStatisticsPeakCenter.jest.js` has the
// other representations.

const SIZE = 32;
const SPACING = 2;
const HOTTEST: Types.Point3 = [16, 16, 16];
const HOTTEST_VALUE = 50;
const WARM_CENTER = 44;
/** The slices are 2 mm apart, with the hottest voxel on the middle one. */
const POSITIONS = Array.from({ length: 17 }, (_, k) => SPACING * k);

let ctx: ToolsContext;
let undo: (() => void)[] = [];

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  undo.forEach((run) => run());
  undo = [];
});

function valueAt([x, y, z]: number[]) {
  if ([x, y, z].every((position, axis) => position === HOTTEST[axis]))
    return HOTTEST_VALUE;

  const isWarm =
    Math.max(
      Math.abs(x - WARM_CENTER),
      Math.abs(y - WARM_CENTER),
      Math.abs(z - HOTTEST[2])
    ) <= 6;

  return isWarm ? 20 : 1;
}

function addPet(name: string, positions: number[]) {
  const imageIds = positions.map((position) => `${name}:${position}`);
  const provider = (type: string, imageId: string) => {
    if (!imageIds.includes(imageId)) return;
    if (type === 'generalSeriesModule')
      return { modality: 'PT', seriesInstanceUID: name };
    if (type === 'scalingModule') return { suvbw: 1 };
  };

  metaData.addProvider(provider, 20000);
  undo.push(() => metaData.removeProvider(provider));
  positions.forEach((z, k) => {
    const scalarData = new Float32Array(SIZE * SIZE);

    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++)
        scalarData[j * SIZE + i] = valueAt([SPACING * i, SPACING * j, z]);

    const image = imageLoader.createAndCacheLocalImage(imageIds[k], {
      scalarData,
      dimensions: [SIZE, SIZE],
      spacing: [SPACING, SPACING],
      origin: [0, 0, z],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
    });

    image.preScale = { enabled: true, scaled: true };
  });
  displaySetRegistry.add(name, { imageIds });

  return imageIds;
}

/** One segment over the hottest voxel and the lesion, on these images. */
function addMask(references: string[]) {
  const masks = imageLoader.createAndCacheDerivedLabelmapImages(references);

  masks.forEach((mask) => {
    const pixels = mask.getPixelData() as Uint8Array;

    for (let j = 6; j < 26; j++) pixels.fill(1, j * SIZE + 6, j * SIZE + 26);
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: masks.map(({ imageId }) => imageId),
          referencedImageIds: references,
        },
      },
    },
  ]);
}

async function open(name: string) {
  ctx = await setupTools({
    tools: [],
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });

  const viewport = ctx.viewport as PlanarViewport;

  await viewport.setDisplaySets({ displaySetId: name });
  await renderAndWait(ctx.element, viewport);

  return viewport;
}

const measure = (viewport?: PlanarViewport) =>
  segmentation
    .get('seg')
    .segment(1)
    .computeStatistics(viewport && { viewport });

type Peak = Awaited<ReturnType<typeof measure>>;

/** The radius is 3 voxels each way: 123 voxels, all but one of them cold. */
const AROUND_HOTTEST = (HOTTEST_VALUE + 122) / 123;

function expectHottest({ max, peakValue, peakPoint }: Peak) {
  expect(max.value).toBe(HOTTEST_VALUE);
  expect(peakValue).toMatchObject({ unit: 'SUV' });
  expect(peakValue.value).toBeCloseTo(AROUND_HOTTEST, 4);
  expect(peakPoint.value).toEqual(HOTTEST);
}

test('a series that makes no volume has its peak around the hottest voxel', async () => {
  // The slice that is missing lies far from both places.
  const imageIds = addPet('gap', [...POSITIONS, 50]);

  addMask(imageIds);

  const viewport = await open('gap');

  expectHottest(await measure(viewport));
  expectHottest(await measure());
});

test('masks for some slices keep that peak when a pane loads the volume', async () => {
  const imageIds = addPet('pet', POSITIONS);

  addMask(imageIds.slice(3, 14));

  const viewport = await open('pet');
  const before = await measure(viewport);

  expectHottest(before);
  await viewport.setDisplaySets({
    displaySetId: 'pet',
    options: { orientation: Core.OrientationAxis.SAGITTAL },
  });
  await viewport.ensureVolume();
  await renderAndWait(ctx.element, viewport);

  const { peakValue, peakPoint } = await measure(viewport);

  expect({ peakValue, peakPoint }).toEqual({
    peakValue: before.peakValue,
    peakPoint: before.peakPoint,
  });
});

test('a regular volume keeps the best of the ten hottest voxels, as in 5.x', async () => {
  addMask(addPet('pet', POSITIONS));

  const viewport = await open('pet');

  for (const orientation of [undefined, Core.OrientationAxis.SAGITTAL]) {
    if (orientation) {
      viewport.setOrientation(orientation);
      await viewport.ensureVolume();
      await renderAndWait(ctx.element, viewport);
    }

    const { max, peakValue, peakPoint } = await measure(viewport);

    expect(max.value).toBe(HOTTEST_VALUE);
    expect(peakValue.value).toBeGreaterThan(8);
    // Within the lesion, far from the hottest voxel.
    expect(Math.min(peakPoint.value[0], peakPoint.value[1])).toBeGreaterThan(
      WARM_CENTER - 7
    );
  }
});
