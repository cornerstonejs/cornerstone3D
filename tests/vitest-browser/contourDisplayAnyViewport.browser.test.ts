import { afterEach, expect, test, vi } from 'vitest';
import {
  Enums as CoreEnums,
  cache,
  imageLoader,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation,
  context,
  destroy,
  Enums,
  init,
  PlanarFreehandContourSegmentationTool,
  SplineContourSegmentationTool,
  segmentation,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import {
  createPlanarViewport,
  dispatchMouseDownOnElement,
  dispatchMouseMoveOnDocument,
  dispatchMouseUpOnDocument,
  renderAndWait,
  setupTools,
  waitForAnnotationRendered,
  type PlanarViewportContext,
} from './harness';

// A segmentation drawn as a contour draws like one drawn as a labelmap: in
// every viewport that the display allows, with or without a tool group, and
// whatever the mode of the contour tool. A tool group adds only interaction.

const Freehand = PlanarFreehandContourSegmentationTool;
const { Contour, Labelmap } = Enums.SegmentationRepresentations;
// The pixels of squares on the 64 x 64 fake image.
const SQUARE = { from: 16, to: 48 };
const HOLE = { from: 24, to: 40 };
const CORNER = { from: 4, to: 12 };

let cleanups: Array<() => void> = [];
afterEach(() => {
  segmentation.removeAllSegmentations();
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  vi.restoreAllMocks();
});

const paths = (element: HTMLDivElement) =>
  element.querySelectorAll('svg.svg-layer path').length;

/** The look of each path of a viewport, and how many rings it has. */
const looks = (element: HTMLDivElement) =>
  [...element.querySelectorAll('svg.svg-layer path')]
    .map((path) =>
      [
        ...['stroke', 'stroke-width', 'fill', 'fill-opacity'].map((name) =>
          path.getAttribute(name)
        ),
        path.getAttribute('d').split('M').length - 1,
      ].join(' ')
    )
    .sort();

const panesWithPaths = (panes: Array<{ element: HTMLDivElement }>) =>
  panes.map(({ element }) => paths(element));

const labelmaps = (viewport: PlanarViewport) =>
  viewport
    .getActors()
    .filter((item) => String(item.representationUID ?? '').startsWith('mask'))
    .length;

/** A viewport in no tool group. */
async function viewportWithoutToolGroup() {
  init();
  const ctx = await createPlanarViewport({ width: 256, height: 256 });
  cleanups.push(() => {
    annotation.state.removeAllAnnotations();
    ctx.cleanup();
    destroy();
  });
  return ctx;
}

/** A viewport with the contour tool in its tool group. */
async function viewportWithTool(activeTool?: string) {
  const ctx = await setupTools({
    tools: [Freehand],
    activeTool,
    viewport: { width: 256, height: 256 },
  });
  cleanups.push(ctx.cleanup);
  return ctx;
}

/** Another viewport of the same images in the engine of `ctx`. */
async function secondViewport(ctx: PlanarViewportContext) {
  const element = document.createElement('div');
  element.style.width = element.style.height = '256px';
  document.body.appendChild(element);
  const viewportId = 'second-' + utilities.uuidv4();
  ctx.renderingEngine.enableElement({
    viewportId,
    type: CoreEnums.ViewportType.PLANAR,
    element,
    defaultOptions: { orientation: CoreEnums.OrientationAxis.ACQUISITION },
  });
  const viewport = ctx.renderingEngine.getViewport<PlanarViewport>(viewportId);
  await viewport.setDisplaySets({
    displaySetId: ctx.displaySetId,
    options: {
      initialImageIdIndex: 0,
      orientation: CoreEnums.OrientationAxis.ACQUISITION,
    },
  });
  await renderAndWait(element, viewport);
  cleanups.push(() => element.remove());
  return { viewport, element };
}

/** The world points of a square of pixels of the first image. */
function ring(ctx: PlanarViewportContext, { from, to } = SQUARE) {
  return [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
  ].map((point) =>
    utilities.imageToWorldCoords(ctx.imageIds[0], point as Types.Point2)
  );
}

/** A contour segmentation with one closed outline of a square, stored as
 * an annotation of the freehand contour tool on the first image. */
function addContour(
  ctx: PlanarViewportContext,
  segmentationId = 'outline',
  square = SQUARE
) {
  const { viewport, imageIds } = ctx;
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { color: [255, 200, 0] } },
      source: { FrameOfReferenceUID: viewport.getFrameOfReferenceUID() },
      representation: { type: Contour },
    },
  ]);
  const polyline = ring(ctx, square);
  const outline = {
    annotationUID: segmentationId + '-outline',
    highlighted: false,
    invalidated: true,
    isLocked: false,
    isVisible: true,
    metadata: {
      ...viewport.getViewReference(),
      referencedImageId: imageIds[0],
      toolName: Freehand.toolName,
    },
    data: {
      segmentation: { segmentationId, segmentIndex: 1 },
      contour: { closed: true, polyline },
      handles: { points: [] },
      cachedStats: {},
    },
  } as unknown as ToolTypes.Annotation;
  annotation.state.addAnnotation(outline);
  return outline;
}

/** A labelmap segmentation with the square painted on the first image. */
function addLabelmap(ctx: PlanarViewportContext, segmentationId = 'mask') {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(ctx.imageIds);
  const pixels = cache.getImage(images[0].imageId).getPixelData();
  const { from, to } = SQUARE;
  for (let j = from; j < to; j++)
    for (let i = from; i < to; i++) pixels[j * 64 + i] = 1;
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { color: [0, 200, 255] } },
      representation: {
        type: Labelmap,
        data: { imageIds: images.map((image) => image.imageId) },
      },
    },
  ]);
}

/** Who drew each contour in each draw of the viewport's annotation layer. */
function recordContourDraws() {
  const prototype = Freehand.prototype as unknown as {
    renderAnnotationInstance(
      context: ToolTypes.AnnotationRenderContext
    ): boolean;
  };
  const spy = vi.spyOn(prototype, 'renderAnnotationInstance');
  return (viewport: Types.IViewport) => {
    const draws = new Map<unknown, Map<string, unknown[]>>();
    spy.mock.calls.forEach(([renderContext], i) => {
      if (renderContext.enabledElement.viewport !== viewport) return;
      const byContour = draws.get(renderContext.svgDrawingHelper) ?? new Map();
      const uid = renderContext.annotation.annotationUID;
      byContour.set(uid, [...(byContour.get(uid) ?? []), spy.mock.contexts[i]]);
      draws.set(renderContext.svgDrawingHelper, byContour);
    });
    return [...draws.values()];
  };
}

test('a viewport in no tool group draws the contour of a segmentation, and closing the eye hides it', async () => {
  const ctx = await viewportWithoutToolGroup();
  addContour(ctx);
  await expect.poll(() => paths(ctx.element)).toBe(1);
  const view = context.forViewport(ctx.viewport);
  expect(view.inspect({ segmentationId: 'outline' })).toMatchObject({
    wouldDraw: true,
    representation: Contour,
  });
  const rendered = waitForAnnotationRendered(ctx.element);
  ctx.viewport.render();
  await rendered;

  const shown = segmentation.get('outline').display.forViewport(ctx.viewport);
  shown.setVisible(false);
  await expect.poll(() => paths(ctx.element)).toBe(0);
  shown.setVisible(true);
  await expect.poll(() => paths(ctx.element)).toBe(1);

  const segment = segmentation
    .get('outline')
    .segment(1)
    .display.forViewport(ctx.viewport);
  segment.setVisible(false);
  await expect.poll(() => paths(ctx.element)).toBe(0);
  segment.setVisible(true);
  await expect.poll(() => paths(ctx.element)).toBe(1);
});

test('a viewport whose tool group has the contour tool active draws each contour once, through that tool', async () => {
  const draws = recordContourDraws();
  const ctx = await viewportWithTool(Freehand.toolName);
  const outline = addContour(ctx);
  await expect.poll(() => paths(ctx.element)).toBe(1);
  await expect.poll(() => draws(ctx.viewport).length).toBeGreaterThan(0);
  const tool = ctx.toolGroup.getToolInstance(Freehand.toolName);
  for (const byContour of draws(ctx.viewport)) {
    expect([...byContour.keys()]).toEqual([outline.annotationUID]);
    expect(byContour.get(outline.annotationUID)).toEqual([tool]);
  }
});

test('a viewport whose tool group has the contour tool disabled still draws the contour, once', async () => {
  const draws = recordContourDraws();
  const ctx = await viewportWithTool();
  ctx.toolGroup.setToolDisabled(Freehand.toolName);
  const outline = addContour(ctx);
  await expect.poll(() => paths(ctx.element)).toBe(1);
  const tool = ctx.toolGroup.getToolInstance(Freehand.toolName);
  for (const byContour of draws(ctx.viewport)) {
    const drawers = byContour.get(outline.annotationUID);
    expect(drawers).toHaveLength(1);
    expect(drawers[0]).not.toBe(tool);
  }
  const view = context.forViewport(ctx.viewport);
  expect(view.inspect({ segmentationId: 'outline' }).reason).toBeUndefined();
  const { annotationUID } = outline;
  expect(view.inspect({ annotationUID }).wouldDraw).toBe(true);
});

test('a labelmap and a contour of the same square show and hide together, with and without a tool group', async () => {
  const ctx = await viewportWithTool(Freehand.toolName);
  const other = await secondViewport(ctx);
  addLabelmap(ctx);
  addContour(ctx);
  const panes = [ctx, other];
  const state = () =>
    panes.map(({ viewport, element }) => [
      labelmaps(viewport) > 0,
      paths(element) > 0,
    ]);
  const both = [true, true];
  const none = [false, false];
  await expect.poll(state).toEqual([both, both]);

  const masks = [segmentation.get('mask'), segmentation.get('outline')];
  for (const mask of masks)
    mask.display.forViewport(other.viewport).setVisible(false);
  await expect.poll(state).toEqual([both, none]);
  for (const mask of masks)
    mask.display.forViewport(other.viewport).resetVisibility();
  await expect.poll(state).toEqual([both, both]);

  const scope = context.forViewport(ctx.viewport).scope;
  for (const segmentationId of ['mask', 'outline'])
    scope.exclude({ segmentationId });
  await expect.poll(state).toEqual([none, both]);
  scope.reset();
  await expect.poll(state).toEqual([both, both]);

  for (const mask of masks) mask.display.setVisible(false);
  await expect.poll(state).toEqual([none, none]);
  for (const mask of masks) mask.display.setVisible(true);
  await expect.poll(state).toEqual([both, both]);
});

test('a viewport without a tool group draws contours with the styles, holes and inactive rule of one with the tool', async () => {
  const ctx = await viewportWithTool(Freehand.toolName);
  const other = await secondViewport(ctx);
  const outline = addContour(ctx);
  addContour(ctx, 'corner', CORNER);
  const live = annotation.get(outline.annotationUID);
  expect(live.contour.addHole(ring(ctx, HOLE))).toBeTruthy();
  const panes = [ctx, other];
  for (const { viewport } of panes)
    context
      .forViewport(viewport)
      .configure({ activeSegmentationId: 'outline' });
  const compare = () => {
    const [withTool, without] = panes.map(({ element }) => looks(element));
    return { withTool, same: withTool.join() === without.join() };
  };
  // The outline with its hole has two rings; the corner has one.
  await expect
    .poll(() => compare().withTool.map((look) => look.split(' ').at(-1)))
    .toEqual(['1', '2']);
  await expect.poll(() => compare().same).toBe(true);

  segmentation.setDefaultStyle(Contour, { outlineWidth: 4 });
  segmentation
    .get('outline')
    .segment(1)
    .display.setStyle({ color: [255, 0, 0, 255] });
  try {
    await expect
      .poll(() => compare().withTool.some((look) => look.includes(' 4 ')))
      .toBe(true);
    await expect
      .poll(() =>
        compare().withTool.some((look) => look.startsWith('rgba(255, 0, 0'))
      )
      .toBe(true);
    await expect.poll(() => compare().same).toBe(true);

    for (const { viewport } of panes)
      context
        .forViewport(viewport)
        .configure({ renderInactiveSegmentations: false });
    await expect
      .poll(() => panes.map(({ element }) => paths(element)))
      .toEqual([1, 1]);
    await expect.poll(() => compare().same).toBe(true);
  } finally {
    segmentation.resetDefaultStyle(Contour);
  }
});

test('a contour drawn with the tool in one viewport shows in a viewport without a tool group', async () => {
  const ctx = await viewportWithTool(Freehand.toolName);
  const other = await secondViewport(ctx);
  const segmentationId = 'drawn';
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {} },
      source: { FrameOfReferenceUID: ctx.viewport.getFrameOfReferenceUID() },
      representation: { type: Contour },
    },
  ]);
  context
    .forViewport(ctx.viewport)
    .configure({ activeSegmentationId: segmentationId });
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
  await renderAndWait(ctx.element, ctx.viewport);

  const corners: Array<[number, number]> = [
    [70, 70],
    [190, 70],
    [190, 190],
    [70, 190],
  ];
  const primary = Enums.MouseBindings.Primary;
  dispatchMouseDownOnElement(ctx.element, corners[0], primary);
  for (const corner of corners.slice(1))
    dispatchMouseMoveOnDocument(ctx.element, corner, primary);
  dispatchMouseMoveOnDocument(ctx.element, corners[0], primary);
  dispatchMouseUpOnDocument(ctx.element, corners[0]);

  await expect.poll(() => annotation.state.getAllAnnotations().length).toBe(1);
  const [drawn] = annotation.state.getAllAnnotations();
  expect(drawn.data.contour.closed).toBe(true);
  await expect.poll(() => panesWithPaths([ctx, other])).toEqual([1, 1]);
});

test('a viewport without the tool draws a spline contour with the configuration that the application gave the tool', async () => {
  const Spline = SplineContourSegmentationTool;
  const ctx = await setupTools({
    tools: [Spline],
    viewport: { width: 256, height: 256 },
  });
  cleanups.push(ctx.cleanup);
  // setToolConfiguration replaces the spline key, so keep the rest of it.
  const { spline } = ctx.toolGroup.getToolInstance(Spline.toolName)
    .configuration as { spline: { configuration: Record<string, object> } };
  const { CATMULLROM } = spline.configuration;
  ctx.toolGroup.setToolConfiguration(Spline.toolName, {
    spline: {
      ...spline,
      configuration: {
        ...spline.configuration,
        CATMULLROM: { ...CATMULLROM, resolution: 4 },
      },
    },
  });
  ctx.toolGroup.setToolPassive(Spline.toolName);
  const other = await secondViewport(ctx);
  const segmentationId = 'spline';
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: {} },
      source: { FrameOfReferenceUID: ctx.viewport.getFrameOfReferenceUID() },
      representation: { type: Contour },
    },
  ]);
  const corners = ring(ctx);
  annotation.state.addAnnotation({
    annotationUID: 'spline-outline',
    highlighted: false,
    invalidated: true,
    isLocked: false,
    isVisible: true,
    metadata: {
      ...ctx.viewport.getViewReference(),
      referencedImageId: ctx.imageIds[0],
      toolName: Spline.toolName,
    },
    data: {
      segmentation: { segmentationId, segmentIndex: 1 },
      spline: { type: 'CATMULLROM' },
      handles: { points: corners },
      contour: { closed: true, polyline: corners },
      cachedStats: {},
    },
  } as unknown as ToolTypes.Annotation);
  // Four segments of resolution 4: 4 x 5 + 1 points. The default
  // resolution, 20, would draw 85.
  const points = ({ element }: { element: HTMLDivElement }) =>
    [...element.querySelectorAll('svg.svg-layer path')].map(
      (path) => path.getAttribute('d').split(/[ML]/).length - 1
    );
  await expect.poll(() => [ctx, other].map(points)).toEqual([[21], [21]]);
  for (let frame = 0; frame < 10; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect([ctx, other].map(points)).toEqual([[21], [21]]);
  }
});
