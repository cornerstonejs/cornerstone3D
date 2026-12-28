import { afterEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  volumeLoader,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  CircleROITool,
  EllipticalROITool,
  Enums,
  PlanarFreehandROITool,
  ProbeTool,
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
});

function provide(ids: string[], type: string, module: unknown) {
  const provider = (asked: string, id: string) =>
    asked === type && ids.includes(id) ? module : undefined;

  metaData.addProvider(provider, 20000);
  cleanups.push(() => metaData.removeProvider(provider));
}

const TOOLS = [
  RectangleROITool,
  CircleROITool,
  EllipticalROITool,
  PlanarFreehandROITool,
  ProbeTool,
];

async function startPane() {
  ctx = await setupTools({
    tools: TOOLS,
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  TOOLS.forEach(({ toolName }) => ctx.toolGroup.setToolEnabled(toolName));

  return ctx.viewport as PlanarViewport;
}

/** Shows the source as a stack, or with an orientation as a volume. */
async function show(orientation?: Core.OrientationAxis, options = {}) {
  const pane = ctx.viewport as PlanarViewport;

  await pane.setDisplaySets({
    displaySetId: 'source',
    options: { ...options, ...(orientation && { orientation }) },
  });
  await renderAndWait(ctx.element, pane);

  return pane;
}

/**
 * Opens a PET of real files, all of them loaded.
 *
 * @param withFactor - whether the files, or the first of them, have a factor
 */
async function openPet({ withFactor = true as boolean | number } = {}) {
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

  if (withFactor)
    provide(
      withFactor === true ? imageIds : imageIds.slice(0, withFactor),
      'scalingModule',
      { suvbw: FACTOR }
    );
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

describe('a PET with a factor for the first three of its six files', () => {
  const inSuv = `${PET_SUV} SUV`;
  const inBqml = `${PET_BQML} raw`;

  /** Measures `points` with a tool, on the plane that the pane shows. */
  async function measureWith(
    { toolName }: { toolName: string },
    pane: PlanarViewport,
    points: Types.Point3[]
  ) {
    const { viewPlaneNormal, viewUp } = pane.getResolvedView().toICamera();
    const isContour = toolName === PlanarFreehandROITool.toolName;
    const record = {
      metadata: {
        ...pane.getViewReference(),
        toolName,
        viewPlaneNormal,
        viewUp,
      },
      data: {
        cachedStats: {},
        handles: {
          points: isContour ? [] : points,
          activeHandleIndex: null,
          textBox: { hasMoved: false },
        },
        ...(isContour && { contour: { closed: true, polyline: points } }),
      },
      highlighted: false,
      invalidated: true,
      isLocked: false,
      isVisible: true,
    } as unknown as Parameters<typeof annotation.state.addAnnotation>[0];
    const uid = annotation.state.addAnnotation(record, pane.element);
    const result = () =>
      Object.values(
        annotation.state.getAnnotation(uid)?.data.cachedStats ?? {}
      )[0] as { mean?: number; value?: number; modalityUnit?: string };
    const valueOf = () => result()?.mean ?? result()?.value;

    pane.render();
    await expect.poll(valueOf).toBeDefined();

    const text = `${valueOf()} ${result().modalityUnit}`;

    annotation.state.removeAnnotation(uid);

    return text;
  }

  /** The handles of each tool around the middle of an axial slice. */
  const handlesAt = (z: number): [(typeof TOOLS)[number], Types.Point3[]][] => {
    const at = (x: number, y: number): Types.Point3 => [30 + x, 30 + y, z];

    return [
      [RectangleROITool, [at(-8, -8), at(8, -8), at(-8, 8), at(8, 8)]],
      [CircleROITool, [at(0, 0), at(8, 0)]],
      // The bottom, the top, the left and the right end of the axes.
      [EllipticalROITool, [at(0, 6), at(0, -6), at(-9, 0), at(9, 0)]],
      [PlanarFreehandROITool, [at(-8, -8), at(8, -8), at(8, 8), at(-8, 8)]],
      [ProbeTool, [at(0, 0)]],
    ];
  };

  async function lookAt(pane: PlanarViewport, slice: number) {
    pane.setViewReference({
      ...pane.getViewReference(),
      cameraFocalPoint: [30, 30, 3 * slice],
    });
    await renderAndWait(ctx.element, pane);
  }

  test.each([
    ['cached images, GPU', false, {}],
    ['images that load with it, GPU', true, {}],
    ['cached images, CPU', false, { renderBackend: 'cpu' }],
  ])(
    'has the unit of the slices that a tool reads, on a volume of %s',
    async (_name, isCold, options) => {
      const imageIds = await openPet({ withFactor: 3 });

      if (isCold)
        imageIds
          .slice(1)
          .forEach((id) => cache.removeImageLoadObject(id, { force: true }));

      const pane = await show(Core.OrientationAxis.AXIAL, options);

      await expect
        .poll(() => imageIds.every((id) => cache.getImage(id)))
        .toBe(true);
      // Not all of it is in SUV, so the volume does not say that it is.
      expect(pane.getImageData().scaling).toBeUndefined();

      for (const [slice, expected] of [
        [1, inSuv],
        [4, inBqml],
      ] as const) {
        await lookAt(pane, slice);
        for (const [tool, points] of handlesAt(3 * slice))
          expect(
            await measureWith(tool, pane, points),
            `${tool.toolName} on slice ${slice}`
          ).toBe(expected);
      }
    }
  );

  test('has no unit across both kinds of slices', async () => {
    await openPet({ withFactor: 3 });

    const pane = await show(Core.OrientationAxis.SAGITTAL);
    const [x] = pane.getViewReference().cameraFocalPoint;
    const rectangle = (from: number, to: number) =>
      [
        [x, 20, from],
        [x, 40, from],
        [x, 20, to],
        [x, 40, to],
      ] as Types.Point3[];
    const measureSlices = (from: number, to: number) =>
      measureWith(RectangleROITool, pane, rectangle(3 * from, 3 * to));

    expect(await measureSlices(0, 2)).toBe(inSuv);
    expect(await measureSlices(3, 5)).toBe(inBqml);
    expect(await measureSlices(0, 5)).toBe(
      `${(PET_SUV + PET_BQML) / 2} unknown`
    );
  });

  test('keeps the unit of each image on a stack', async () => {
    await openPet({ withFactor: 3 });

    const pane = await show();

    for (const [slice, unit, scaling] of [
      [0, inSuv, { PT: {} }],
      [5, `${PET_BQML} BQML`, {}],
    ] as const) {
      await pane.setImageIdIndex(slice);
      await renderAndWait(ctx.element, pane);
      expect(pane.getImageData().scaling).toEqual(scaling);
      for (const [tool, points] of handlesAt(3 * slice))
        expect(await measureWith(tool, pane, points)).toBe(unit);
    }
  });

  test('is in SUV once the other files have a factor too', async () => {
    const imageIds = await openPet({ withFactor: 3 });

    provide(imageIds.slice(3), 'scalingModule', { suvbw: FACTOR });
    imageIds
      .slice(3)
      .forEach((id) => cache.removeImageLoadObject(id, { force: true }));

    const pane = await show(Core.OrientationAxis.AXIAL);

    await expect
      .poll(() => imageIds.every((id) => cache.getImage(id)))
      .toBe(true);
    expect(pane.getImageData().scaling).toEqual({ PT: { suvbw: FACTOR } });
    await lookAt(pane, 4);
    expect(await measureRoi(pane)).toBe(inSuv);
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
