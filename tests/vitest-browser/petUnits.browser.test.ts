import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  volumeLoader,
  utilities as coreUtilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  Enums,
  RectangleROITool,
  segmentation,
  utilities,
} from '@cornerstonejs/tools';
import { renderAndWait, setupTools, type ToolsContext } from './harness';
import { addPart10File, initPart10, PART10_SIZE } from './harness/part10Series';
import { registerWadoRsSeries } from './harness/wadoRsSeries';

// The unit of a PET value is a claim, and the depth of a slice too. Both come
// from the source: the factor that the loader used, or what an application says
// of a volume that it made. Real files, loaders, metadata, panes and worker.

const GREY = 100;
const SLOPE = 2;
const FACTOR = 0.25;
const SLICES = 6;
/** The segment has 4 pixels on each of slices 2 and 3. */
const VOLUME = 8 * 2 * 2 * 3;

let ctx: ToolsContext | undefined;
let cleanups: (() => unknown)[] = [];

afterEach(() => {
  annotation.state.removeAllAnnotations();
  ctx?.cleanup();
  ctx = undefined;
  displaySetRegistry.remove('source');
  cleanups.forEach((cleanup) => cleanup());
  cleanups = [];
  // The next local files get the same image ids.
  coreUtilities.calibratedPixelSpacingMetadataProvider.clear();
});

function provide(ids: string[], type: string, module: unknown) {
  const provider = (asked: string, id: string) =>
    asked === type && ids.includes(id) ? module : undefined;

  metaData.addProvider(provider, 20000);
  cleanups.push(() => metaData.removeProvider(provider));
}

async function startPane() {
  ctx = await setupTools({
    tools: [RectangleROITool],
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  ctx.toolGroup.setToolEnabled(RectangleROITool.toolName);

  return ctx.viewport as PlanarViewport;
}

/** Shows the source as a stack, or with an orientation as a volume. */
async function show(orientation?: Core.OrientationAxis) {
  const pane = ctx.viewport as PlanarViewport;

  await pane.setDisplaySets({
    displaySetId: 'source',
    ...(orientation && { options: { orientation } }),
  });
  await renderAndWait(ctx.element, pane);

  return pane;
}

/** Opens a PET of real files, all of them loaded. */
async function openPet({ withFactor = true } = {}) {
  await startPane();
  cleanups.push(initPart10());

  const imageIds = Array.from({ length: SLICES }, (_, k) =>
    addPart10File(
      {
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.128',
        Modality: 'PT',
        Units: 'BQML',
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        ImagePositionPatient: [0, 0, 3 * k],
        PixelSpacing: [2, 2],
        SliceThickness: 3,
        RescaleSlope: SLOPE,
      },
      [GREY]
    )
  );

  if (withFactor) provide(imageIds, 'scalingModule', { suvbw: FACTOR });
  displaySetRegistry.add('source', { imageIds });
  await show();
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

  return imageIds;
}

function addSegment(labelmap: { imageIds: string[]; volumeId?: string }) {
  labelmap.imageIds.slice(2, 4).forEach((id) => {
    const { voxelManager } = cache.getImage(id);

    for (const row of [10, 11])
      for (const column of [10, 11])
        voxelManager.setAtIndex(row * PART10_SIZE + column, 1);
  });

  const { imageIds, volumeId, ...references } = labelmap;

  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: { ...references, ...(volumeId ? { volumeId } : { imageIds }) },
      },
    },
  ]);
}

const maskOf = (referencedImageIds: string[]) => ({
  imageIds: imageLoader
    .createAndCacheDerivedLabelmapImages(referencedImageIds)
    .map(({ imageId }) => imageId),
  referencedImageIds,
});

async function measureSegment() {
  const stats = await segmentation.get('seg').segment(1).computeStatistics();
  const totals = await utilities.segmentation.computeMetabolicStats({
    segmentationIds: ['seg'],
    segmentIndex: 1,
  });

  return { stats, totals };
}

/** What a rectangle on the middle of a pane measures. */
async function measureRoi(pane: PlanarViewport) {
  const [x, y, z] = pane.getViewReference().cameraFocalPoint;
  const corners = [
    [x - 8, y - 8, z],
    [x + 8, y - 8, z],
    [x - 8, y + 8, z],
    [x + 8, y + 8, z],
  ] as Types.Point3[];
  const { annotationUID } = RectangleROITool.hydrate(pane, corners);
  const results = () =>
    Object.values(
      annotation.state.getAnnotation(annotationUID)?.data.cachedStats ?? {}
    ) as { mean?: number; modalityUnit?: string }[];

  pane.render();
  await expect.poll(() => results()[0]?.mean).toBeDefined();

  const [{ mean, modalityUnit }] = results();

  annotation.state.removeAnnotation(annotationUID);

  return `${mean} ${modalityUnit}`;
}

const PET_SUV = GREY * SLOPE * FACTOR;
const PET_BQML = GREY * SLOPE;

function expectSegment(
  { stats, totals }: Awaited<ReturnType<typeof measureSegment>>,
  mean: number,
  unit: string
) {
  expect(stats.mean).toMatchObject({ value: mean, unit });
  expect([stats.stdDev.unit, stats.median.unit]).toEqual([unit, unit]);
  expect(stats.volume).toMatchObject({ value: VOLUME, unit: 'mm³' });
  expect(totals.tmtv).toBeCloseTo(VOLUME / 1000, 9);

  if (unit !== 'SUV') {
    expect(stats.peakValue).toBeUndefined();
    expect(stats.peakPoint).toBeUndefined();
    expect(stats.lesionGlycolysis).toBeUndefined();
    expect(totals.tlg).toBeUndefined();

    return;
  }

  expect(stats.peakValue).toMatchObject({ value: mean, unit });
  expect(stats.peakPoint.value).toHaveLength(3);
  expect(stats.lesionGlycolysis.value).toBeCloseTo(mean * VOLUME, 4);
  expect(totals.tlg).toBeCloseTo((mean * VOLUME) / 1000, 6);
}

describe('a PET of real files', () => {
  test('is in SUV on every pane, also when a segment was measured first', async () => {
    const imageIds = await openPet();

    expect(await measureRoi(await show())).toBe(`${PET_SUV} SUV`);
    addSegment(maskOf(imageIds));
    expectSegment(await measureSegment(), PET_SUV, 'SUV');

    // The statistics made the volume that this pane shows.
    const pane = await show(Core.OrientationAxis.AXIAL);

    expect(await measureRoi(pane)).toBe(`${PET_SUV} SUV`);
    expectSegment(await measureSegment(), PET_SUV, 'SUV');
  });

  test.each([
    ['a stack', undefined, `${PET_BQML} BQML`],
    ['a volume', Core.OrientationAxis.AXIAL, `${PET_BQML} raw`],
  ])(
    'is not in SUV when the factor comes after the pixels, on %s',
    async (_name, orientation, roi) => {
      const imageIds = await openPet({ withFactor: false });

      provide(imageIds, 'scalingModule', { suvbw: FACTOR });
      expect(await measureRoi(await show(orientation))).toBe(roi);
      addSegment(maskOf(imageIds));
      expectSegment(await measureSegment(), PET_BQML, 'BQML');
    }
  );

  test('is in SUV once the images are loaded again with the factor', async () => {
    const imageIds = await openPet({ withFactor: false });

    provide(imageIds, 'scalingModule', { suvbw: FACTOR });
    cache.purgeCache();
    expect(await measureRoi(await show())).toBe(`${PET_SUV} SUV`);
    addSegment(maskOf(imageIds));
    expectSegment(await measureSegment(), PET_SUV, 'SUV');
  });
});

describe('a PET volume that an application made', () => {
  test.each([
    ['says that it is in SUV', { PT: { suvbw: FACTOR } }, 'SUV'],
    ['does not say it', undefined, 'raw'],
  ])('that %s', async (_name, scaling, unit) => {
    await startPane();

    const size = PART10_SIZE * PART10_SIZE;
    const volume = volumeLoader.createLocalVolume('made-pet', {
      dimensions: [PART10_SIZE, PART10_SIZE, SLICES],
      spacing: [2, 2, 3],
      origin: [5, -7, 11],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      metadata: {
        FrameOfReferenceUID: 'made',
        Modality: 'PT',
      } as Types.Metadata,
      scalarData: new Float32Array(size * SLICES).fill(7),
    });

    cleanups.push(() => cache.purgeCache());
    volume.scaling = scaling;
    displaySetRegistry.add('source', {
      imageIds: volume.imageIds,
      volumeId: volume.volumeId,
    });

    const pane = await show(Core.OrientationAxis.AXIAL);

    expect(await measureRoi(pane)).toBe(`7 ${unit}`);

    const { volumeId, imageIds } =
      volumeLoader.createAndCacheDerivedLabelmapVolume(volume.volumeId, {
        volumeId: 'made-mask',
      });

    addSegment({ volumeId, imageIds });
    expectSegment(await measureSegment(), 7, unit);
  });
});

// Only SpacingBetweenSlices tells the depth here. There is no SliceThickness.
describe('the distance of slices that a file states', () => {
  const sources = {
    'WADO-URI': (positions: number[], spacing?: number) => {
      cleanups.push(initPart10());

      return positions.map((z) =>
        addPart10File(
          {
            ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
            ImagePositionPatient: [0, 0, z],
            PixelSpacing: [1, 1],
            SliceThickness: undefined,
            SpacingBetweenSlices: spacing,
          },
          [GREY]
        )
      );
    },
    'WADO-RS': (positions: number[], spacing?: number) => {
      const series = registerWadoRsSeries({
        name: `distance-${Math.random()}`,
        slices: positions.length,
        attributes: (k) => ({
          '00080060': { vr: 'CS', Value: ['CT'] },
          '00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] },
          '00200032': { vr: 'DS', Value: [0, 0, positions[k]] },
          '00280030': { vr: 'DS', Value: [1, 1] },
          ...(spacing && { '00180088': { vr: 'DS', Value: [spacing] } }),
        }),
        value: () => GREY,
      });

      series.answerAtOnce(true);
      cleanups.push(series.unregister);

      return series.imageIds;
    },
  };
  /** The volume of 4 pixels of 1 mm² on each slice. */
  async function volumeOf(imageIds: string[]) {
    displaySetRegistry.add('source', { imageIds });
    await show();
    await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id)));

    const mask = maskOf(imageIds);

    mask.imageIds.forEach((id) => {
      const { voxelManager } = cache.getImage(id);

      for (const index of [70, 71, 72, 73]) voxelManager.setAtIndex(index, 1);
    });
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        segments: { 1: {} },
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: mask,
        },
      },
    ]);

    const { volume } = await segmentation
      .get('seg')
      .segment(1)
      .computeStatistics();

    return `${volume.value} ${volume.unit}`;
  }

  describe.each(Object.keys(sources) as (keyof typeof sources)[])(
    '%s',
    (loader) => {
      test.each([
        ['is the depth of a single image', [0], 3, '12 mm³'],
        ['is not made up when it is missing', [0], undefined, '4 voxels'],
        // Without it these positions look like a wider spacing.
        [
          'tells missing slices',
          [0, 3, 6, 12, 18, 24, 27, 30],
          3,
          `${8 * 4 * 3} mm³`,
        ],
      ])('%s', async (_name, positions, spacing, expected) => {
        await startPane();
        expect(await volumeOf(sources[loader](positions, spacing))).toBe(
          expected
        );
      });
    }
  );
});
