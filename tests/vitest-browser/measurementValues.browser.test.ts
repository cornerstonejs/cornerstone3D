import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  imageLoader,
  init as coreInit,
  metaData,
  ProgressiveRetrieveImages,
  RenderingEngine,
  triggerEvent,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import { registerDisplaySetMetadata } from '@cornerstonejs/metadata';
import {
  addTool,
  annotation,
  BidirectionalTool,
  BrushTool,
  CircleROITool,
  context,
  destroy,
  EllipticalROITool,
  Enums as ToolEnums,
  init,
  LengthTool,
  LivewireContourSegmentationTool,
  LivewireContourTool,
  measurementTargetFilters,
  PlanarFreehandROITool,
  ProbeTool,
  RectangleROITool,
  ScaleOverlayTool,
  segmentation,
  SplineContourSegmentationTool,
  SplineROITool,
  ToolGroupManager,
  utilities as toolUtilities,
} from '@cornerstonejs/tools';
import {
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  mouseClick,
  mouseDrag,
  mouseDragPath,
  registerHeldImageStack,
  type HeldImageStack,
  type HeldStackOptions,
} from './harness';
import { addPart10File, initPart10, PART10_SIZE } from './harness/part10Series';
import { registerWadoRsSeries } from './harness/wadoRsSeries';

// What a measurement says on screen and in its stored results: the unit that the
// file or the user gives it, the values of the display set and of the stage of
// the image that are on the pane, and the shape after the last movement.

const { CalibrationTypes, Events, OrientationAxis, ViewportType } = Enums;
const { allPixelData, forId } = measurementTargetFilters;
const SIZE = 256;
const ENGINE = 'engine';

type Point = [number, number];
type Stats = Record<string, number & string>;

let stacks: HeldImageStack[] = [];
let engine: RenderingEngine | undefined;
let elements: HTMLDivElement[] = [];
let cleanups: (() => unknown)[] = [];

beforeEach(() => {
  coreInit();
  init();
});

afterEach(async () => {
  annotation.state.removeAllAnnotations();
  segmentation.removeAllSegmentations();
  ToolGroupManager.destroy();
  engine?.destroy();
  engine = undefined;
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  for (const cleanup of cleanups) {
    await cleanup();
  }
  cleanups = [];
  displaySetRegistry.clear();
  utilities.calibratedPixelSpacingMetadataProvider.clear();
  utilities.imageRetrieveMetadataProvider.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Long enough for a few frames, and for statistics that are throttled. */
const settle = () => wait(250);

/** A click counts once it cannot be the first half of a double click. */
async function click({ element }: PlanarViewport, point: Point) {
  mouseClick(element, point);
  await wait(450);
}

const frame = () => new Promise(requestAnimationFrame);

function addStack(options: HeldStackOptions & { name: string }) {
  const stack = registerHeldImageStack(options);

  stacks.push(stack);
  displaySetRegistry.add(options.name, { imageIds: stack.imageIds });

  return stack;
}

function addMetadata(imageId: string, modules: Record<string, unknown>) {
  const provider = (type: string, id: string) =>
    id === imageId ? modules[type] : undefined;

  metaData.addProvider(provider, 30000);
  cleanups.push(() => metaData.removeProvider(provider));
}

function createPane(viewportId: string) {
  engine ??= new RenderingEngine(ENGINE);

  const element = document.createElement('div');

  element.style.width = element.style.height = `${SIZE}px`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

/** Adds a tool to the panes and binds it to the primary button. */
function useTool(
  Tool: { toolName: string },
  panes: PlanarViewport[],
  configuration = {}
) {
  addTool(Tool);

  const group =
    ToolGroupManager.getToolGroup('tools') ??
    ToolGroupManager.createToolGroup('tools');

  group.addTool(Tool.toolName, configuration);
  panes.forEach(({ id }) => group.addViewport(id, ENGINE));
  Object.keys(group.toolOptions).forEach((name) => group.setToolPassive(name));
  group.setToolActive(Tool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });

  return group;
}

const all = () => annotation.state.getAllAnnotations();

/** The stored results of an annotation, by default of the only one. */
const resultsOf = (record = all()[0]) =>
  Object.values(record?.data.cachedStats ?? {}) as Stats[];

/** The lines of text on a pane. */
const textOn = ({ element }: PlanarViewport) =>
  Array.from(element.querySelectorAll('svg tspan'), (line) =>
    line.textContent.trim()
  );

describe.each(['gpu', 'cpu'] as const)('Measurements on the %s', (backend) => {
  async function mount(
    viewport: PlanarViewport,
    displaySetId: string,
    options: Record<string, unknown> = {}
  ) {
    await viewport.setDisplaySets({
      displaySetId,
      options: { renderBackend: backend, ...options },
    });
    await settle();
  }

  async function scrollTo(viewport: PlanarViewport, imageIdIndex: number) {
    void viewport.setImageIdIndex(imageIdIndex);
    await settle();
  }

  /** Opens one image, and draws a line and a rectangle of 8 by 4 pixels. */
  async function measureOn(imageId: string) {
    displaySetRegistry.add('one', { imageIds: [imageId] });

    const pane = createPane('pane');

    await mount(pane, 'one');
    useTool(LengthTool, [pane]);

    const { indexToWorld } = pane.getImageData()
      .imageData as Types.CPUImageData;
    const at = (i: number, j: number) =>
      pane.worldToCanvas(indexToWorld([i, j, 0]) as Types.Point3) as Point;
    const draw = async () => {
      mouseDrag(pane.element, at(10, 10), at(18, 10));
      await settle();
      useTool(RectangleROITool, [pane]);
      mouseDrag(pane.element, at(10, 16), at(18, 20));
      await settle();
    };
    const read = () => {
      const [line, rectangle] = ['Length', 'RectangleROI'].map(
        (toolName) =>
          resultsOf(all().find((a) => a.metadata.toolName === toolName))[0]
      );

      return [
        Number(line.length).toFixed(1),
        line.unit,
        Number(rectangle.area).toFixed(1),
        rectangle.areaUnit,
      ].join(' ');
    };

    await draw();

    return { pane, read };
  }

  describe('lengths and areas of real files', () => {
    const sources = {
      'WADO-URI': (spacing?: number[]) => {
        cleanups.push(initPart10());

        return addPart10File(
          { Modality: 'OT', PixelSpacing: spacing, SliceThickness: undefined },
          [100]
        );
      },
      'WADO-RS': (spacing?: number[]) => {
        const series = registerWadoRsSeries({
          name: `secondary-${Math.random()}`,
          slices: 1,
          attributes: () => ({
            '00080060': { vr: 'CS', Value: ['OT'] },
            ...(spacing && { '00280030': { vr: 'DS', Value: spacing } }),
          }),
          value: () => 100,
        });

        series.answerAtOnce(true);
        cleanups.push(series.unregister);

        return series.imageIds[0];
      },
    };

    // None of the files has a position, so the loaders say for all of them that
    // they filled something in.
    describe.each(Object.keys(sources) as (keyof typeof sources)[])(
      '%s',
      (loader) => {
        test.each([
          ['no pixel spacing', undefined, '8.0 px 32.0 px²'],
          ['a pixel spacing of 1 x 1', [1, 1], '8.0 mm 32.0 mm²'],
          ['a pixel spacing of 0.5 x 2', [0.5, 2], '16.0 mm 32.0 mm²'],
        ])('a file with %s', async (_name, spacing, expected) => {
          const { pane, read } = await measureOn(sources[loader](spacing));

          expect(read()).toBe(expected);
          expect(textOn(pane).join(' ')).toContain(expected.split(' ')[1]);
        });

        test('a file with no pixel spacing that the user calibrates', async () => {
          const imageId = sources[loader]();
          const { pane, read } = await measureOn(imageId);

          expect(read()).toBe('8.0 px 32.0 px²');
          // 4 pixels are 1 mm.
          toolUtilities.calibrateImageSpacing(imageId, engine, 4);
          await settle();

          expect(read()).toBe('2.0 mm User 2.0 mm² User');
          expect(textOn(pane)).toContain('2.00 mm User');

          toolUtilities.calibrateImageSpacing(imageId, engine, {
            type: CalibrationTypes.UNCALIBRATED,
          });
          await settle();
          expect(read()).toBe('8.0 px 32.0 px²');
        });
      }
    );
  });

  describe('values of a PET file', () => {
    // The loader gives 2 * 100 Bq/mL, and SUV with a factor that it can use.
    test.each([
      ['a factor of 0.25', 0.25, 50, 'SUV'],
      ['a factor of 0, for a weight of 0', 0, 200, 'BQML'],
      ['a factor of Infinity, for a dose of 0', Infinity, 200, 'BQML'],
    ])('with %s', async (_name, suvbw, mean, unit) => {
      cleanups.push(initPart10());

      const imageId = addPart10File(
        {
          SOPClassUID: '1.2.840.10008.5.1.4.1.1.128',
          Modality: 'PT',
          RescaleSlope: 2,
        },
        [100]
      );

      addMetadata(imageId, {
        scalingModule: { suvbw },
        petSeriesModule: { units: 'BQML' },
      });

      const { pane } = await measureOn(imageId);

      useTool(ProbeTool, [pane]);
      await click(pane, [128, 40]);

      const [rectangle, probe] = ['RectangleROI', 'Probe'].map(
        (toolName) =>
          resultsOf(all().find((a) => a.metadata.toolName === toolName))[0]
      );

      expect([rectangle.mean, rectangle.modalityUnit]).toEqual([mean, unit]);
      expect([probe.value, probe.modalityUnit]).toEqual([mean, unit]);

      const [mask] = imageLoader.createAndCacheDerivedLabelmapImages([imageId]);

      mask.voxelManager.setAtIndex(5 * PART10_SIZE + 5, 1);
      segmentation.addSegmentations([
        {
          segmentationId: 'seg',
          segments: { 1: {} },
          representation: {
            type: ToolEnums.SegmentationRepresentations.Labelmap,
            data: { imageIds: [mask.imageId], referencedImageIds: [imageId] },
          },
        },
      ]);

      const statistics = (await toolUtilities.segmentation.getStatistics({
        segmentationId: 'seg',
        segmentIndices: 1,
      })) as unknown as Record<string, { value: number; unit: string }>;

      expect(statistics.mean).toMatchObject({ value: mean, unit });
    });
  });

  describe('the display set that a filter names', () => {
    const typed = (displaySetId: string, imageIds: string[], Modality = 'CT') =>
      registerDisplaySetMetadata(imageIds, {
        displaySetId,
        imageIds,
        underlyingImageIds: imageIds,
        instances: imageIds.map(() => ({ Modality })),
        isDisplayable: true,
      } as never);

    /** Draws a rectangle that measures only what the filter keeps. */
    async function drawFor(pane: PlanarViewport, id: string) {
      annotation.state.removeAllAnnotations();
      ToolGroupManager.destroyToolGroup('tools');
      useTool(RectangleROITool, [pane], {
        targetsFilter: allPixelData,
        ...(id && { targetPredicate: forId(id) }),
      });
      mouseDrag(pane.element, [100, 100], [160, 150]);
      await settle();

      return {
        means: resultsOf()
          .filter(({ mean }) => mean !== undefined)
          .map(({ mean }) => Math.round(mean)),
        hasText: textOn(pane).length > 0,
      };
    }
    const nothing = { means: [], hasText: false };

    test('is the one on the pane when another has some of its images', async () => {
      const { imageIds } = addStack({ name: 'images', value: () => 40 });
      const pane = createPane('pane');

      typed('A', imageIds);
      typed('B', imageIds.slice(0, 3));
      await mount(pane, 'A');

      expect(await drawFor(pane, 'A')).toEqual({ means: [40], hasText: true });
      expect(await drawFor(pane, 'B')).toEqual(nothing);

      typed('KO', imageIds.slice(0, 3), 'KO');
      expect(await drawFor(pane, '')).toEqual({ means: [40], hasText: true });
    });

    test.each([
      ['its images only', {}],
      ['a short volume id', { volumeId: 'ct-volume' }],
    ])(
      'has values in every plane when it is registered with %s',
      async (_name, registration) => {
        const { imageIds } = addStack({
          name: 'images',
          sliceCount: 24,
          value: () => 40,
        });
        const pane = createPane('pane');

        displaySetRegistry.add('ct', { imageIds, ...registration });
        await mount(pane, 'ct');
        expect(await drawFor(pane, 'ct')).toEqual({
          means: [40],
          hasText: true,
        });

        pane.setDisplaySetAppearance('ct', { slabThickness: 4 });
        await settle();
        expect(await drawFor(pane, 'ct')).toEqual({
          means: [40],
          hasText: true,
        });

        await mount(pane, 'ct', { orientation: OrientationAxis.SAGITTAL });
        expect(await drawFor(pane, 'ct')).toEqual({
          means: [40],
          hasText: true,
        });
        expect(await drawFor(pane, 'other')).toEqual(nothing);
      }
    );

    test.each([
      ['an ellipse', EllipticalROITool],
      ['a probe', ProbeTool],
      ['a two-way line', BidirectionalTool],
      ['a freehand contour', PlanarFreehandROITool],
    ])(
      '%s stays, without values, where the filter keeps nothing',
      async (_name, Tool) => {
        addStack({ name: 'ct' });

        const pane = createPane('pane');
        const points = [
          [10, 8],
          [10, 20],
          [4, 14],
          [16, 14],
        ].map(([x, y]) => [x, y, 0]);

        await mount(pane, 'ct');
        useTool(Tool, [pane], {
          targetsFilter: allPixelData,
          targetPredicate: forId('other'),
        });
        annotation.state.addAnnotation({
          annotationUID: 'stored',
          highlighted: false,
          invalidated: true,
          isLocked: false,
          isVisible: true,
          metadata: { ...pane.getViewReference(), toolName: Tool.toolName },
          data: {
            handles: { points, activeHandleIndex: null },
            contour: { closed: true, polyline: points },
            cachedStats: {},
          },
        } as never);
        await settle();

        expect(
          pane.element.querySelectorAll(
            'svg path, svg line, svg circle, svg ellipse'
          ).length
        ).toBeGreaterThan(0);
        expect(textOn(pane).join(' ')).not.toMatch(/\d/);
      }
    );

    test('is told from another of the same modality on one pane', async () => {
      for (const [name, grey] of [
        ['before', 40],
        ['after', 90],
      ] as const) {
        addStack({ name, sliceCount: 24, value: () => grey });
      }

      const pane = createPane('pane');
      const options = {
        orientation: OrientationAxis.SAGITTAL,
        renderBackend: backend,
      };

      await pane.setDisplaySets(
        { displaySetId: 'before', options },
        { displaySetId: 'after', options }
      );
      await wait(500);

      expect((await drawFor(pane, 'after')).means).toEqual([90]);
      expect((await drawFor(pane, 'before')).means).toEqual([40]);
      expect((await drawFor(pane, '')).means).toEqual([40, 90]);
    });
  });

  describe('a stack that loads in two stages', () => {
    /** Opens a stack whose first stage reads 70 and whose last one reads 80. */
    async function openLossy() {
      utilities.imageRetrieveMetadataProvider.add('stack', {
        ...ProgressiveRetrieveImages.sequentialRetrieveStages,
        retrieveOptions: { default: {}, singleFast: {}, singleFinal: {} },
      });

      const stack = addStack({
        name: 'staged',
        lossyValue: () => 70,
        value: () => 80,
      });
      const pane = createPane('pane');

      stack.hold(0);
      await mount(pane, 'staged');

      return { stack, pane };
    }

    const box = (y: number): Types.Point3[] => [
      [10, y, 0],
      [16, y, 0],
      [10, y + 4, 0],
      [16, y + 4, 0],
    ];

    const valueOf = (record?: ReturnType<typeof all>[number]) => {
      const [{ mean, value }] = resultsOf(record);

      return mean ?? value;
    };

    test.each([
      ['a rectangle', RectangleROITool],
      ['a circle', CircleROITool],
      ['an ellipse', EllipticalROITool],
      ['a probe', ProbeTool],
      ['a freehand contour', PlanarFreehandROITool],
    ])('%s gets the values of the last one', async (_name, Tool) => {
      const { stack, pane } = await openLossy();

      useTool(Tool, [pane]);
      if ((Tool as unknown) === ProbeTool) {
        await click(pane, [120, 120]);
      } else if ((Tool as unknown) === PlanarFreehandROITool) {
        mouseDragPath(pane.element, [
          [90, 90],
          [120, 90],
          [150, 90],
          [150, 150],
          [90, 150],
          [90, 120],
          [90, 91],
        ]);
      } else {
        mouseDrag(pane.element, [100, 100], [160, 150]);
      }
      await settle();
      expect(valueOf()).toBe(70);

      stack.release(0);
      await settle();
      expect(valueOf()).toBe(80);
      expect(textOn(pane).join(' ')).toContain('80');
    });

    test('several rectangles all do, also when the last stage came while another image showed', async () => {
      const { stack, pane } = await openLossy();

      useTool(RectangleROITool, [pane]);
      for (const y of [4, 14, 24]) {
        RectangleROITool.hydrate(pane, box(y));
      }
      await settle();
      expect(all().map((record) => valueOf(record))).toEqual([70, 70, 70]);

      await scrollTo(pane, 3);
      stack.release(0);
      await settle();
      expect(all().map((record) => valueOf(record))).toEqual([70, 70, 70]);

      await scrollTo(pane, 0);
      await wait(500);
      expect(all().map((record) => valueOf(record))).toEqual([80, 80, 80]);
    });

    test('a report keeps its values, and a stored rectangle without values gets the last ones', async () => {
      const { stack, pane } = await openLossy();
      const target = `imageId:${stack.imageIds[0]}`;
      const reported = {
        Modality: 'CT',
        area: 99,
        areaUnit: 'mm²',
        mean: 45.6,
        max: 51,
        stdDev: 2.5,
      };
      useTool(RectangleROITool, [pane]);

      const [report, empty] = [8, 18].map((y) =>
        RectangleROITool.hydrate(pane, box(y))
      );

      report.data.cachedStats = { [target]: { ...reported } } as never;
      annotation.state.removeAnnotation(report.annotationUID);
      annotation.state.addAnnotation(report);
      pane.render();
      await settle();
      expect([valueOf(report), valueOf(empty)]).toEqual([45.6, 70]);

      stack.release(0);
      await settle();
      expect([valueOf(report), valueOf(empty)]).toEqual([45.6, 80]);
      expect(resultsOf(report)).toEqual([reported]);
    });

    describe.each([
      ['a rectangle', RectangleROITool],
      ['a probe', ProbeTool],
    ])('%s that was copied from the first stage', (_name, Tool) => {
      const points: Types.Point3[] =
        Tool === ProbeTool ? [[12, 12, 0]] : box(8);

      const copies = {
        'a copy': (uid: string) => {
          const [copy] = annotation.state.copyAnnotations([uid], {
            collectionId: annotation.state.getAnnotation(uid).collectionId,
          }) as string[];

          return copy;
        },
        'a saved and restored one': (uid: string) => {
          const saved = annotation.state.save();

          annotation.state.removeAllAnnotations();
          annotation.state.restore(saved);

          return uid;
        },
        'a deleted one after Undo': (uid: string) => {
          annotation.state.removeAnnotation(uid, { recordHistory: true });
          utilities.HistoryMemo.DefaultHistoryMemo.undo();

          return uid;
        },
      };

      test.each(Object.keys(copies) as (keyof typeof copies)[])(
        '%s gets the values of the last one',
        async (kind) => {
          for (const isElsewhere of [false, true]) {
            const { stack, pane } = await openLossy();

            useTool(Tool, [pane]);
            const { annotationUID } = Tool.hydrate(pane, points as never);

            await settle();
            const uid = copies[kind](annotationUID);
            const record = () => annotation.state.getAnnotation(uid);

            expect(valueOf(record())).toBe(70);
            if (isElsewhere) await scrollTo(pane, 3);
            stack.release(0);
            await settle();
            if (isElsewhere) await scrollTo(pane, 0);
            await wait(500);
            expect([isElsewhere, valueOf(record())]).toEqual([isElsewhere, 80]);
            annotation.state.removeAllAnnotations();
            ToolGroupManager.destroy();
            engine.destroy();
            engine = undefined;
            cache.purgeCache();
            stacks.pop().unregister();
          }
        }
      );
    });
  });

  describe('a finding of a report on a pane that shows the series as a volume', () => {
    const REPORTED = {
      Modality: 'CT',
      area: 99,
      areaUnit: 'mm²',
      length: 77,
      unit: 'mm',
      mean: 45.6,
      max: 51,
      stdDev: 2.5,
      value: 45.6,
      modalityUnit: 'HU',
      index: [1, 1, 1],
      radius: 5,
      radiusUnit: 'mm',
      perimeter: 9,
    };
    const corners: Types.Point3[] = [
      [10, 8, 3],
      [16, 8, 3],
      [10, 12, 3],
      [16, 12, 3],
    ];

    async function open(Tool: typeof RectangleROITool, points = corners) {
      const stack = addStack({ name: 'series', value: (k) => 20 * (k + 1) });
      const [pane, side] = ['pane', 'side'].map(createPane);

      await mount(pane, 'series', { initialImageIdIndex: 3 });
      useTool(Tool, [pane, side]);

      const finding = Tool.hydrate(pane, points);
      const target = `imageId:${stack.imageIds[3]}`;

      finding.data.cachedStats = { [target]: { ...REPORTED } } as never;
      annotation.state.removeAnnotation(finding.annotationUID);
      annotation.state.addAnnotation(finding);
      pane.render();
      await settle();

      const said = () => finding.data.cachedStats[target];
      const measured = () =>
        Object.entries(finding.data.cachedStats)
          .filter(([id]) => id.startsWith('volumeId:'))
          .map(([, result]) => result as Stats);

      expect(said()).toEqual(REPORTED);
      await mount(side, 'series', { orientation: OrientationAxis.AXIAL });
      side.setViewReference(pane.getViewReference());
      side.render();
      await settle();

      return { stack, pane, side, finding, said, measured };
    }

    test.each([
      ['a rectangle', RectangleROITool, corners],
      ['a circle', CircleROITool, [corners[0], corners[1]]],
      ['an ellipse', EllipticalROITool, corners],
      ['a probe', ProbeTool, [corners[0]]],
      ['a line', LengthTool, [corners[0], corners[1]]],
    ] as [string, typeof RectangleROITool, Types.Point3[]][])(
      '%s keeps what the report says beside the values of the volume',
      async (_name, Tool, points) => {
        const { pane, said, measured } = await open(Tool, points);

        expect(measured()).toHaveLength(1);
        expect(said()).toEqual(REPORTED);
        pane.render();
        await settle();
        expect(textOn(pane).join(' ')).toMatch(/45\.6|77/);
      }
    );

    test('also when more of the volume arrives, and until the user changes it', async () => {
      const { pane, side, finding, said, measured } =
        await open(RectangleROITool);
      const [volumeId] = Object.keys(finding.data.cachedStats)
        .filter((id) => id.startsWith('volumeId:'))
        .map((id) => utilities.getVolumeId(id));
      const [before] = measured();

      triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, {
        volumeId,
        FrameOfReferenceUID: finding.metadata.FrameOfReferenceUID,
      });
      expect(finding.invalidated).toBe(true);
      for (const { element } of [pane, side]) {
        toolUtilities.triggerAnnotationRender(element);
      }
      await settle();
      expect(measured()).toHaveLength(1);
      expect(measured()[0]).not.toBe(before);
      expect(said()).toEqual(REPORTED);

      // The stack shows another image when the next pixels arrive.
      await scrollTo(pane, 6);
      triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, {
        volumeId,
        FrameOfReferenceUID: finding.metadata.FrameOfReferenceUID,
      });
      toolUtilities.triggerAnnotationRender(side.element);
      await settle();
      expect(said()).toEqual(REPORTED);
      await scrollTo(pane, 3);

      annotation.state.updateAnnotationData(finding.annotationUID, {
        label: 'node',
      });
      pane.render();
      side.render();
      await settle();
      expect(said()).toEqual(REPORTED);

      annotation.state.updateAnnotationData(finding.annotationUID, {
        handles: { points: corners.map(([x, y, z]) => [x + 1, y, z]) },
      });
      pane.render();
      side.render();
      await settle();
      expect(said()).toMatchObject({ mean: 80 });
    });
  });

  describe('a stroke with the brush', () => {
    test('changes no measurement, on a pane that draws the mask as a volume', async () => {
      const { imageIds } = addStack({
        name: 'ct',
        sliceCount: 20,
        size: 64,
        value: () => 120,
      });
      const stackPane = createPane('stack');
      const volumePane = createPane('volume');

      await mount(stackPane, 'ct', { initialImageIdIndex: 5 });
      await mount(volumePane, 'ct', { orientation: OrientationAxis.CORONAL });
      volumePane.setDisplaySetAppearance('ct', { slabThickness: 10 });
      await settle();

      const panes = [stackPane, volumePane];

      useTool(RectangleROITool, panes);
      mouseDrag(volumePane.element, [100, 116], [150, 140]);
      await settle();

      const [measured] = all();
      const report = RectangleROITool.hydrate(stackPane, [
        [10, 10, 5],
        [16, 10, 5],
        [10, 16, 5],
        [16, 16, 5],
      ]);
      const reported = {
        [`imageId:${imageIds[5]}`]: {
          Modality: 'CT',
          area: 99,
          areaUnit: 'mm²',
          mean: 45.6,
          max: 51,
          stdDev: 2.5,
        },
      };

      report.data.cachedStats = structuredClone(reported) as never;
      expect(resultsOf(measured)[0].mean).toBe(120);

      const before = resultsOf(measured)[0];
      const masks = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);

      segmentation.addSegmentations([
        {
          segmentationId: 'seg',
          segments: { 1: {} },
          representation: {
            type: ToolEnums.SegmentationRepresentations.Labelmap,
            data: {
              imageIds: masks.map(({ imageId }) => imageId),
              referencedImageIds: imageIds,
            },
          },
        },
      ]);
      context.forViewport(stackPane).configure({ activeSegmentationId: 'seg' });
      segmentation.segmentIndex.setActiveSegmentIndex('seg', 1);
      await settle();

      const changed: string[] = [];
      const volumes: string[] = [];
      const onModified = (evt: Event) =>
        changed.push((evt as CustomEvent).detail.changeType);
      const onVolume = (evt: Event) =>
        volumes.push((evt as CustomEvent).detail.volumeId);

      eventTarget.addEventListener(
        ToolEnums.Events.ANNOTATION_MODIFIED,
        onModified
      );
      eventTarget.addEventListener(Events.IMAGE_VOLUME_MODIFIED, onVolume);
      cleanups.push(() => {
        eventTarget.removeEventListener(
          ToolEnums.Events.ANNOTATION_MODIFIED,
          onModified
        );
        eventTarget.removeEventListener(Events.IMAGE_VOLUME_MODIFIED, onVolume);
      });
      addTool(BrushTool);

      const group = ToolGroupManager.getToolGroup('tools');

      group.addToolInstance('brush', BrushTool.toolName, {
        activeStrategy: 'FILL_INSIDE_CIRCLE',
        brushSize: 4,
      });
      group.setToolPassive(RectangleROITool.toolName);
      group.setToolActive('brush', { bindings: [{ mouseButton: 1 }] });
      mouseDrag(stackPane.element, [200, 200], [220, 200]);
      await settle();

      const painted = masks[5].voxelManager.getScalarData() as Uint8Array;

      expect(painted.some(Boolean)).toBe(true);
      // The pane tells that the volume of the mask changed.
      expect(volumes.length).toBeGreaterThan(0);
      expect(changed).toEqual([]);
      expect(report.data.cachedStats).toEqual(reported);
      expect(resultsOf(measured)[0]).toBe(before);
    });
  });

  describe('a contour after a quick drag', () => {
    const corners: Point[] = [
      [80, 90],
      [170, 90],
      [170, 170],
      [80, 170],
    ];

    /** Draws a closed contour of four control points, click by click. */
    async function draw(pane: PlanarViewport) {
      for (const point of [...corners, corners[0]]) {
        pane.element.dispatchEvent(
          new MouseEvent('mousemove', {
            bubbles: true,
            clientX: pane.element.getBoundingClientRect().left + point[0],
            clientY: pane.element.getBoundingClientRect().top + point[1],
          })
        );
        await click(pane, point);
      }
    }

    /** Drags a control point in a few frames and lets go at once. */
    async function drag({ element }: PlanarViewport, from: Point, to: Point) {
      dispatchMouseDownOnElement(element, from, 1);
      for (const part of [0.25, 0.5, 0.75, 1]) {
        dispatchMouseMoveOnDocument(
          element,
          [0, 1].map((axis) =>
            Math.round(from[axis] + (to[axis] - from[axis]) * part)
          ) as Point,
          1
        );
        await frame();
      }
      dispatchMouseUpOnDocument(element, to);
      await wait(400);
    }

    const shownArea = (pane: PlanarViewport) =>
      Number(/Area: ([\d.]+)/.exec(textOn(pane).join(' '))?.[1]);

    /** The area inside the outline as it is now, in the 1 mm pixels. */
    const areaOfOutline = () => {
      const outline = all()[0].data.contour.polyline;

      return Math.abs(
        outline.reduce((sum, [x, y], i) => {
          const [nextX, nextY] = outline[(i + 1) % outline.length];

          return sum + (x * nextY - nextX * y) / 2;
        }, 0)
      );
    };

    test.each([
      ['spline', SplineROITool, {}],
      ['livewire', LivewireContourTool, { calculateStats: true }],
    ])(
      'the %s shows the area of its last shape',
      async (_name, Tool, configuration) => {
        addStack({
          name: 'ct',
          value: (_slice, column, row) => 100 + ((column * 7 + row * 13) % 5),
        });

        const pane = createPane('pane');

        await mount(pane, 'ct');
        useTool(Tool, [pane], configuration);
        await draw(pane);
        expect(all()).toHaveLength(1);
        expect(all()[0].data.contour.closed).toBe(true);

        for (const to of [
          [220, 40],
          [170, 90],
          [230, 60],
        ] as Point[]) {
          const [x, y] = pane.worldToCanvas(all()[0].data.handles.points[1]);

          await drag(pane, [Math.round(x), Math.round(y)], to);

          const area = areaOfOutline();

          expect(Math.abs(shownArea(pane) - area) / area).toBeLessThan(0.01);
          expect(Math.abs(resultsOf()[0].area - area) / area).toBeLessThan(
            0.01
          );
          expect(all()[0].invalidated).toBe(false);
        }
      }
    );

    test('an open freehand line shows the last of two changes in a row', async () => {
      addStack({ name: 'ct' });

      const pane = createPane('pane');

      await mount(pane, 'ct');
      useTool(PlanarFreehandROITool, [pane]);
      mouseDragPath(pane.element, [
        [60, 60],
        [90, 60],
        [120, 60],
        [150, 60],
      ]);
      await settle();

      const [line] = all();

      expect(line.data.contour.closed).toBe(false);
      for (const count of [6, 4]) {
        line.data.contour.polyline = Array.from({ length: count }, (_, i) => [
          5 + i,
          8,
          0,
        ]);
        line.invalidated = true;
        pane.render();
        await frame();
        await frame();
      }
      await settle();

      expect(resultsOf()[0].length).toBeCloseTo(3);
      expect(textOn(pane)).toEqual(['3.00 mm']);
    });

    test('a spline shows the area of a point that the application moved', async () => {
      addStack({ name: 'ct' });

      const pane = createPane('pane');

      await mount(pane, 'ct');
      useTool(SplineROITool, [pane]);
      await draw(pane);

      const before = shownArea(pane);

      all()[0].data.handles.points[1] = pane.canvasToWorld([230, 30]);
      pane.render();
      await settle();

      const area = areaOfOutline();

      expect(area).toBeGreaterThan(before * 1.1);
      expect(Math.abs(shownArea(pane) - area) / area).toBeLessThan(0.01);
    });

    test.each([
      ['spline', SplineContourSegmentationTool, {}],
      [
        'spline that is set up for statistics',
        SplineContourSegmentationTool,
        { calculateStats: true },
      ],
      ['livewire', LivewireContourSegmentationTool, {}],
    ])(
      'the %s of a segmentation announces each change once and comes to rest',
      async (_name, Tool, configuration) => {
        addStack({
          name: 'ct',
          value: (_slice, column, row) => 100 + ((column * 7 + row * 13) % 5),
        });

        const pane = createPane('pane');

        await mount(pane, 'ct');
        segmentation.addSegmentations([
          {
            segmentationId: 'seg',
            segments: { 1: {} },
            representation: {
              type: ToolEnums.SegmentationRepresentations.Contour,
            },
          },
        ]);
        context.forViewport(pane).configure({ activeSegmentationId: 'seg' });
        useTool(Tool, [pane], configuration);

        const points = corners.map((point) => pane.canvasToWorld(point));

        // A drawn segment is stored as freehand contours, a restored one can
        // be of any tool.
        annotation.state.addAnnotation({
          annotationUID: 'stored',
          highlighted: false,
          invalidated: true,
          isLocked: false,
          isVisible: true,
          metadata: {
            ...pane.getViewReference(),
            referencedImageId: pane.getCurrentImageId(),
            toolName: Tool.toolName,
          },
          data: {
            handles: { points, activeHandleIndex: null },
            contour: { closed: true, polyline: points },
            segmentation: { segmentationId: 'seg', segmentIndex: 1 },
            ...((Tool as unknown) === SplineContourSegmentationTool && {
              spline: { type: 'BSPLINE' },
            }),
            cachedStats: {},
          },
        } as never);
        await settle();

        let count = 0;
        const onData = () => count++;

        eventTarget.addEventListener(
          ToolEnums.Events.SEGMENTATION_DATA_MODIFIED,
          onData
        );
        cleanups.push(() =>
          eventTarget.removeEventListener(
            ToolEnums.Events.SEGMENTATION_DATA_MODIFIED,
            onData
          )
        );
        await wait(300);
        expect(count).toBe(0);

        // The second change comes while statistics would wait for the first.
        for (let change = 0; change < 2; change++) {
          all()[0].invalidated = true;
          pane.render();
          await frame();
          await frame();
        }
        await wait(300);
        expect(count).toBe(2);
        expect(all()[0].invalidated).toBe(false);
      }
    );
  });

  test('a range of slices never takes the image that a stack still loads', async () => {
    const { AnnotationMultiSlice } = toolUtilities;
    const stack = addStack({ name: 'ct' });
    const pane = createPane('pane');

    await mount(pane, 'ct', { initialImageIdIndex: 2 });
    useTool(ProbeTool, [pane]);
    await click(pane, [120, 120]);

    const [stored] = all();
    // An application can prepare an annotation before it adds it.
    const prepared = structuredClone(stored);

    prepared.annotationUID = 'prepared';
    stack.hold(7);
    await scrollTo(pane, 7);

    for (const end of [() => stack.fail(7), () => stack.unregister()]) {
      expect(pane.getCurrentImageIdIndex()).toBe(7);
      expect(pane.getCurrentImageId()).toBe(stack.imageIds[2]);

      expect(AnnotationMultiSlice.setSingle(pane, stored)).toBe(false);
      expect(AnnotationMultiSlice.getFrameRange(stored)).toBe(3);

      expect(AnnotationMultiSlice.setSingle(pane, prepared)).toBe(true);
      expect(AnnotationMultiSlice.getFrameRange(prepared)).toBe(3);
      expect(prepared.metadata.referencedImageId).toBe(stack.imageIds[2]);
      AnnotationMultiSlice.setStartRange(pane, prepared, 0);
      AnnotationMultiSlice.setEndRange(pane, prepared);
      expect(AnnotationMultiSlice.getFrameRange(prepared)).toEqual([1, 3]);
      end();
      await settle();
    }
  });

  test('a range of slices takes the image of a scroll once it is there', async () => {
    const { AnnotationMultiSlice } = toolUtilities;
    const stack = addStack({ name: 'ct' });
    const pane = createPane('pane');

    await mount(pane, 'ct', { initialImageIdIndex: 2 });
    useTool(ProbeTool, [pane]);
    await click(pane, [120, 120]);
    await scrollTo(pane, 7);

    const [probe] = all();

    expect(AnnotationMultiSlice.setSingle(pane, probe)).toBe(true);
    expect(AnnotationMultiSlice.getFrameRange(probe)).toBe(8);
    expect(probe.metadata.referencedImageId).toBe(stack.imageIds[7]);
  });

  describe('the scale bar', () => {
    function enableScale(panes: PlanarViewport[]) {
      addTool(ScaleOverlayTool);

      const group = ToolGroupManager.createToolGroup('scale');

      group.addTool(ScaleOverlayTool.toolName, { viewportId: panes[0].id });
      panes.forEach(({ id }) => group.addViewport(id, ENGINE));
      group.setToolEnabled(ScaleOverlayTool.toolName);

      return group;
    }

    /** The label of the bar, and its length in pixels of the image. */
    const barOn = (pane: PlanarViewport) => {
      const [bar] = Array.from(pane.element.querySelectorAll('svg line'));

      if (!bar) {
        return;
      }

      const [x1, x2] = ['x1', 'x2'].map((name) =>
        Number(bar.getAttribute(name))
      );
      const { imageData } = pane.getImageData() as Types.CPUIImageData;
      const [from, to] = [x1, x2].map(
        (x) => imageData.worldToIndex(pane.canvasToWorld([x, SIZE / 2]))[0]
      );

      return `${textOn(pane)[0]} over ${Math.round(Math.abs(to - from))} pixels`;
    };

    test('says px for an image without a pixel spacing, and mm once it is calibrated', async () => {
      cleanups.push(initPart10());

      const imageId = addPart10File({ PixelSpacing: undefined }, [100]);

      displaySetRegistry.add('one', { imageIds: [imageId] });

      const pane = createPane('px');

      await mount(pane, 'one');
      enableScale([pane]);
      await settle();
      expect(barOn(pane)).toBe('10 px over 10 pixels');

      toolUtilities.calibrateImageSpacing(imageId, engine, 2);
      await settle();
      expect(barOn(pane)).toBe('5 mm over 10 pixels');
    });

    test('comes back on a pane that is opened again under its id, or with another series', async () => {
      addStack({ name: 'a', frameOfReferenceUID: 'frame-a' });
      addStack({
        name: 'b',
        frameOfReferenceUID: 'frame-b',
        spacing: () => 10,
      });

      const first = createPane('again');

      await mount(first, 'a');
      enableScale([first]);
      await settle();
      expect(barOn(first)).toBe('10 mm over 10 pixels');

      await mount(first, 'b');
      expect(barOn(first)).toBe('10 cm over 10 pixels');

      ToolGroupManager.destroyToolGroup('scale');
      engine.disableElement('again');

      const second = createPane('again');

      await mount(second, 'a');
      enableScale([second]);
      await settle();
      expect(barOn(second)).toBe('10 mm over 10 pixels');
    });

    test('comes with the first image of a pane that was empty when it was enabled', async () => {
      addStack({ name: 'a' });

      const [shown, empty] = ['shown', 'empty'].map(createPane);

      await mount(shown, 'a');
      enableScale([empty, shown]);
      await settle();
      expect([shown, empty].map((pane) => textOn(pane).length)).toEqual([1, 0]);

      await mount(empty, 'a');
      expect([shown, empty].map(barOn)).toEqual([
        '10 mm over 10 pixels',
        '10 mm over 10 pixels',
      ]);
    });

    test('follows each pane of its group, whatever frame its images have', async () => {
      addStack({ name: 'a', frameOfReferenceUID: 'frame-a' });
      addStack({ name: 'b', frameOfReferenceUID: 'frame-b' });

      const [one, two] = ['one', 'two'].map(createPane);

      await mount(one, 'a');
      await mount(two, 'b');
      enableScale([one, two]);
      await settle();
      expect([one, two].map(barOn)).toEqual([
        '10 mm over 10 pixels',
        '10 mm over 10 pixels',
      ]);

      two.setZoom(4);
      two.render();
      await settle();
      expect([one, two].map(barOn)).toEqual([
        '10 mm over 10 pixels',
        '2 mm over 2 pixels',
      ]);
    });
  });
});
