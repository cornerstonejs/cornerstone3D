import { afterEach, expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums as Core,
  imageLoader,
  metaData,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  CircleROIStartEndThresholdTool,
  Enums,
  RectangleROIStartEndThresholdTool,
  segmentation,
} from '@cornerstonejs/tools';
import { createStudy } from '../../packages/tools/examples/viewportDisplay/createStudy';
import {
  mouseDrag,
  renderAndWait,
  setupTools,
  type ToolsContext,
} from './harness';

// Statistics with real panes, the public API and the real compute worker.

const SIZE = 64;
let ctx: ToolsContext;
let undo: (() => void)[] = [];

afterEach(() => {
  ctx?.cleanup();
  ctx = undefined;
  undo.forEach((run) => run());
  undo = [];
});

async function open(tool?: { toolName: string }) {
  ctx = await setupTools({
    tools: tool ? [tool] : [],
    viewport: { skipDisplaySets: true, width: 256, height: 256 },
  });
  return ctx.viewport as PlanarViewport;
}

type Series = {
  modality: string;
  positions: number[];
  row?: Types.Point3;
  column?: Types.Point3;
  corner?: Types.Point3;
  value: (point: Types.Point3, k: number) => number;
};

/** Caches and registers a series of 1 x 1 mm pixels. */
function addSeries(
  name: string,
  {
    modality,
    positions,
    row = [1, 0, 0],
    column = [0, 1, 0],
    corner = [0, 0, 0],
    value,
  }: Series
) {
  const normal = [
    row[1] * column[2] - row[2] * column[1],
    row[2] * column[0] - row[0] * column[2],
    row[0] * column[1] - row[1] * column[0],
  ];
  const imageIds = positions.map((_, k) => `${name}:${k}`);
  const provider = (type: string, imageId: string) => {
    if (!imageIds.includes(imageId)) return;
    if (type === 'generalSeriesModule')
      return { modality, seriesInstanceUID: name };
    if (type === 'scalingModule' && modality === 'PT') return { suvbw: 1 };
  };
  metaData.addProvider(provider, 20000);
  undo.push(() => metaData.removeProvider(provider));
  positions.forEach((position, k) => {
    const origin = corner.map((c, a) => c + normal[a] * position);
    const scalarData = new Float32Array(SIZE * SIZE);
    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++) {
        const point = origin.map((o, a) => o + row[a] * i + column[a] * j);
        scalarData[j * SIZE + i] = value(point as Types.Point3, k);
      }
    const image = imageLoader.createAndCacheLocalImage(imageIds[k], {
      scalarData,
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: origin as Types.Point3,
      direction: [...row, ...column, ...normal] as Types.Mat3,
      frameOfReferenceUID: 'frame',
    });
    if (modality === 'PT') image.preScale = { enabled: true, scaled: true };
  });
  displaySetRegistry.add(name, { imageIds });
  return imageIds;
}

function addMask(
  references: string[],
  paint: (pixels: ArrayLike<number>) => void
) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(references);
  images.forEach((image) => paint(image.getPixelData()));
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: { 1: {} },
      representation: {
        type: Enums.SegmentationRepresentations.Labelmap,
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: references,
        },
      },
    },
  ]);
}

const block = (pixels: ArrayLike<number>) => {
  for (let j = 30; j < 34; j++)
    (pixels as Uint8Array).fill(1, j * SIZE + 30, j * SIZE + 34);
};

test('a PET with a missing slice has a volume, a mean and an SUV peak', async () => {
  const viewport = await open();
  // The slice at 6 mm is missing.
  const positions = [0, 3, 9, 12, 15];
  const imageIds = addSeries('pet', {
    modality: 'PT',
    positions,
    value: (_point, k) => k + 1,
  });
  await viewport.setDisplaySets({ displaySetId: 'pet' });
  await renderAndWait(ctx.element, viewport);
  addMask(imageIds, block);

  const stats = await segmentation
    .get('seg')
    .segment(1)
    .computeStatistics({ viewport });
  expect(stats.mean).toMatchObject({ value: 3, unit: 'SUV' });
  expect(stats.max.value).toBe(5);
  expect(stats.volume).toMatchObject({ value: 5 * 16 * 3, unit: 'mm³' });
  // The slices at 9, 12 and 15 mm lie in the sphere around the last one.
  expect(stats.peakValue.value).toBeGreaterThan(4);
  expect(stats.peakValue.value).toBeLessThan(5);
  expect(stats.peakPoint.value[2]).toBeCloseTo(15);
  expect(stats.lesionGlycolysis.value).toBeCloseTo(3 * 240);
});

test('a mask on one image of a series uses the distance to the next slice', async () => {
  const viewport = await open();
  const imageIds = addSeries('ct', {
    modality: 'CT',
    positions: [0, 3, 6, 9],
    value: () => 40,
  });
  await viewport.setDisplaySets({ displaySetId: 'ct' });
  await renderAndWait(ctx.element, viewport);
  addMask([imageIds[1]], block);
  const stats = await segmentation
    .get('seg')
    .segment(1)
    .computeStatistics({ viewport });
  expect(stats.volume).toMatchObject({ value: 48, unit: 'mm³' });
});

test('a pane on a phase without masks has no statistics', async () => {
  const viewport = await open();
  const study = createStudy();
  undo.push(study.dispose);
  const phase = (n: number) => study.imageIds.slice((n - 1) * 5, n * 5);
  await viewport.setDisplaySets({
    displaySetId: study.displaySetId,
    options: { orientation: Core.OrientationAxis.AXIAL },
  });
  await viewport.ensureVolume();
  addMask([...phase(10), ...phase(12)], block);

  const segment = segmentation.get('seg').segment(1);
  for (const orientation of [
    Core.OrientationAxis.AXIAL,
    Core.OrientationAxis.SAGITTAL,
  ]) {
    viewport.setViewState({ orientation });
    // The mask volume stays on the last phase that it covers.
    for (const n of [10, 11, 12, 11, 13, 10]) {
      study.volume.dimensionGroupNumber = n;
      await renderAndWait(ctx.element, viewport);
      const expected = n === 10 || n === 12 ? 5 * 16 : undefined;
      const [ofPane, ofVolume] = await Promise.all([
        segment.computeStatistics({ viewport }),
        segment.computeStatistics(),
      ]);
      expect(ofPane?.count.value, `${orientation} ${n}`).toBe(expected);
      expect(ofVolume?.count.value, `volume ${n}`).toBe(expected);
    }
  }
});

const LAST = SIZE - 1;
const ACQUISITIONS: Record<
  string,
  Pick<Series, 'row' | 'column' | 'corner'>
> = {
  axial: { row: [1, 0, 0], column: [0, 1, 0], corner: [0, 0, 0] },
  sagittal: { row: [0, 1, 0], column: [0, 0, -1], corner: [LAST, 0, LAST] },
  coronal: { row: [1, 0, 0], column: [0, 0, -1], corner: [0, 0, LAST] },
};

test.each([RectangleROIStartEndThresholdTool, CircleROIStartEndThresholdTool])(
  'a start/end threshold ROI reads the same tissue in every acquisition',
  async (Tool) => {
    const results = [];
    for (const [name, geometry] of Object.entries(ACQUISITIONS)) {
      const viewport = await open(Tool);
      ctx.toolGroup.setToolConfiguration(Tool.toolName, {
        numSlicesToPropagate: 4,
      });
      ctx.toolGroup.setToolActive(Tool.toolName, {
        bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
      });
      addSeries(name, {
        modality: 'CT',
        positions: Array.from({ length: SIZE }, (_, k) => k),
        ...geometry,
        // A lesion in the middle of the body.
        value: ([x, y, z]) =>
          Math.hypot(x - 32, y - 32, z - 32) <= 3 ? 1000 : 100,
      });
      await viewport.setDisplaySets({
        displaySetId: name,
        options: { orientation: Core.OrientationAxis.CORONAL },
      });
      await viewport.ensureVolume();
      viewport.setViewReference({
        FrameOfReferenceUID: 'frame',
        cameraFocalPoint: [32, 32, 32],
        viewPlaneNormal: viewport.getResolvedView().toICamera().viewPlaneNormal,
      } as Types.ViewReference);
      await renderAndWait(ctx.element, viewport);
      // The middle row of the ROI lies beside the lesion.
      const at = (x: number, z: number) =>
        viewport.worldToCanvas([x, 32, z]) as [number, number];
      const isCircle = Tool === CircleROIStartEndThresholdTool;
      mouseDrag(
        ctx.element,
        isCircle ? at(32, 37) : at(22, 47),
        isCircle ? at(43, 37) : at(42, 27),
        { steps: 6 }
      );
      const [record] = annotation.state.getAnnotations({
        toolName: Tool.toolName,
      });
      const { statistics } = record.data.cachedStats as unknown as {
        statistics: {
          max: number;
          statsArray: { name: string; value: number }[];
        };
      };
      const count = statistics.statsArray.find((s) => s.name === 'count').value;
      results.push({ name, max: statistics.max, count });
      ctx.cleanup();
    }
    const [axial] = results;
    expect(axial.count).toBeGreaterThan(5 * 200);
    for (const { name, max, count } of results) {
      expect(max, name).toBe(1000);
      // One line of voxels per slice was about 20 of the 400 pixels.
      expect(Math.abs(count / axial.count - 1), name).toBeLessThan(0.15);
    }
  }
);
