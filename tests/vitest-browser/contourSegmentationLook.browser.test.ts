import { afterEach, expect, test } from 'vitest';
import { eventTarget, utilities, type Types } from '@cornerstonejs/core';
import {
  annotation,
  context,
  destroy,
  Enums,
  init,
  LivewireContourSegmentationTool,
  PlanarFreehandContourSegmentationTool,
  PlanarFreehandROITool,
  SplineContourSegmentationTool,
  segmentation,
  utilities as toolsUtilities,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import {
  createPlanarViewport,
  setupTools,
  type PlanarViewportContext,
} from './harness';

// A segmentation drawn as contours takes its look from the display styles
// only, as a labelmap does. The configuration of a contour tool shapes the
// outline and what the tool draws while it edits, never the look of the
// contours at rest. A freehand ROI measures and keeps its configuration.

const Freehand = PlanarFreehandContourSegmentationTool;
const { Contour } = Enums.SegmentationRepresentations;
// Squares of pixels on the 64 x 64 fake image.
const SQUARE = { from: 16, to: 48 };
const CORNER = { from: 4, to: 12 };
const FAR = { from: 52, to: 60 };

let cleanups: Array<() => void> = [];
afterEach(() => {
  segmentation.removeAllSegmentations();
  annotation.state.removeAllAnnotations();
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
});

const svgNodes = (element: HTMLDivElement, selector: string) =>
  element.querySelectorAll(`svg.svg-layer ${selector}`).length;

/** The stroke, stroke width and fill opacity of each path, by stroke. */
const looks = (element: HTMLDivElement) =>
  Object.fromEntries(
    [...element.querySelectorAll('svg.svg-layer path')].map((path) => [
      path.getAttribute('stroke'),
      [
        Number(path.getAttribute('stroke-width')),
        Number(path.getAttribute('fill-opacity')),
      ],
    ])
  );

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

function addSegmentation(ctx: PlanarViewportContext, segmentationId: string) {
  segmentation.addSegmentations([
    {
      segmentationId,
      segments: { 1: { color: [255, 200, 0] } },
      source: { FrameOfReferenceUID: ctx.viewport.getFrameOfReferenceUID() },
      representation: { type: Contour },
    },
  ]);
}

/** A stored contour on the first image, of a segment or of no segmentation. */
function addOutline(
  ctx: PlanarViewportContext,
  annotationUID: string,
  toolName: string,
  polyline: Types.Point3[],
  data: Record<string, unknown> = {}
) {
  const { viewport, imageIds } = ctx;
  annotation.state.addAnnotation({
    annotationUID,
    highlighted: false,
    invalidated: true,
    isLocked: false,
    isVisible: true,
    metadata: {
      ...viewport.getViewReference(),
      referencedImageId: imageIds[0],
      toolName,
    },
    data: {
      handles: { points: [], activeHandleIndex: null },
      contour: { closed: true, polyline },
      cachedStats: {},
      ...data,
    },
  } as unknown as ToolTypes.Annotation);
}

test('a contour segmentation draws with its display styles and ignores the look settings of its tool; a freehand ROI keeps them', async () => {
  const ctx = await setupTools({
    tools: [Freehand, PlanarFreehandROITool],
    activeTool: Freehand.toolName,
    viewport: { width: 256, height: 256 },
  });
  cleanups.push(ctx.cleanup);
  const { toolGroup, element } = ctx;
  toolGroup.setToolPassive(PlanarFreehandROITool.toolName);
  toolGroup.setToolConfiguration(Freehand.toolName, { fillOpacity: 0 });
  toolGroup.setToolConfiguration(PlanarFreehandROITool.toolName, {
    fillOpacity: 0.7,
    calculateStats: false,
  });
  addSegmentation(ctx, 'outline');
  context
    .forViewport(ctx.viewport)
    .configure({ activeSegmentationId: 'outline' });
  addOutline(ctx, 'outline-1', Freehand.toolName, ring(ctx), {
    segmentation: { segmentationId: 'outline', segmentIndex: 1 },
  });
  addOutline(
    ctx,
    'measured',
    PlanarFreehandROITool.toolName,
    ring(ctx, CORNER)
  );
  const segment = 'rgba(255, 200, 0, 1)';
  const fill = () => looks(element)[segment];
  const roiFill = () =>
    Object.entries(looks(element)).find(([stroke]) => stroke !== segment)?.[1];

  // Outline 1 and fill 0.5 of an active segmentation, not the fill 0 of its tool.
  await expect.poll(fill).toEqual([1, 0.5]);
  await expect.poll(roiFill).toEqual([expect.any(Number), 0.7]);

  segmentation.setDefaultStyle(Contour, { outlineWidth: 4, renderFill: false });
  try {
    await expect.poll(fill).toEqual([4, 0]);
    toolGroup.setToolConfiguration(Freehand.toolName, { fillOpacity: 0.9 });
    segmentation
      .get('outline')
      .segment(1)
      .display.setStyle({ renderFill: true, fillAlpha: 0.2 }, Contour);
    await expect.poll(fill).toEqual([4, 0.2]);
    toolGroup.setToolConfiguration(PlanarFreehandROITool.toolName, {
      fillOpacity: 0.1,
    });
    await expect.poll(roiFill).toEqual([expect.any(Number), 0.1]);
  } finally {
    segmentation.resetDefaultStyle(Contour);
  }
});

test('a spline or livewire contour of a segmentation draws no control polygon and no statistics text at rest, whatever its tool says', async () => {
  const Spline = SplineContourSegmentationTool;
  const Livewire = LivewireContourSegmentationTool;
  const ctx = await setupTools({
    tools: [Spline, Livewire],
    viewport: { width: 256, height: 256 },
  });
  cleanups.push(ctx.cleanup);
  const { toolGroup, element } = ctx;
  for (const Tool of [Spline, Livewire]) {
    toolGroup.setToolConfiguration(Tool.toolName, { calculateStats: true });
    toolGroup.setToolPassive(Tool.toolName);
  }
  addSegmentation(ctx, 'outline');
  const segmentationTarget = { segmentationId: 'outline', segmentIndex: 1 };
  const corners = ring(ctx);
  // A B-spline shows the connectors of its control points by default.
  addOutline(ctx, 'spline', Spline.toolName, corners, {
    segmentation: segmentationTarget,
    spline: { type: 'BSPLINE' },
    handles: { points: corners, activeHandleIndex: null },
  });
  const far = ring(ctx, FAR);
  addOutline(ctx, 'livewire', Livewire.toolName, far, {
    segmentation: segmentationTarget,
    handles: { points: far, activeHandleIndex: null },
  });

  await expect.poll(() => svgNodes(element, 'path')).toBe(2);
  for (let frame = 0; frame < 5; frame++)
    await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(svgNodes(element, 'polyline')).toBe(0);
  expect(svgNodes(element, 'text')).toBe(0);
  // Statistics are still computed, as the tool is configured to.
  await expect
    .poll(
      () =>
        Object.values(
          annotation.state.getAnnotation('livewire').data.cachedStats
        )[0]?.['area']
    )
    .toBeGreaterThan(0);

  // The tool shows its aids with the handles, while a contour is hovered.
  annotation.state.getAnnotation('spline').highlighted = true;
  toolsUtilities.triggerAnnotationRender(element);
  await expect.poll(() => svgNodes(element, 'polyline')).toBe(1);
  annotation.state.getAnnotation('spline').highlighted = false;
  toolsUtilities.triggerAnnotationRender(element);
  await expect.poll(() => svgNodes(element, 'polyline')).toBe(0);
});

test('SEGMENTATION_RENDERED of a contour fires when its contours are drawn', async () => {
  init();
  const ctx = await createPlanarViewport({ width: 256, height: 256 });
  cleanups.push(() => {
    ctx.cleanup();
    destroy();
  });
  const { element, viewport } = ctx;
  // The paths on screen at each event of a contour, by segmentation.
  const pathsAtEvent: Record<string, number[]> = {};
  const listener = (event: Event) => {
    const { detail } =
      event as ToolTypes.EventTypes.SegmentationRenderedEventType;
    if (detail.viewportId !== viewport.id || detail.type !== Contour) return;
    (pathsAtEvent[detail.segmentationId] ??= []).push(
      svgNodes(element, 'path')
    );
  };
  eventTarget.addEventListener(
    Enums.Events.SEGMENTATION_RENDERED,
    listener as EventListener
  );
  cleanups.push(() =>
    eventTarget.removeEventListener(
      Enums.Events.SEGMENTATION_RENDERED,
      listener as EventListener
    )
  );

  addSegmentation(ctx, 'outline');
  addOutline(ctx, 'outline-1', Freehand.toolName, ring(ctx), {
    segmentation: { segmentationId: 'outline', segmentIndex: 1 },
  });
  await expect.poll(() => pathsAtEvent.outline?.length).toBeGreaterThan(0);
  expect(pathsAtEvent.outline).toEqual(pathsAtEvent.outline.map(() => 1));

  // A second segmentation: each of its events comes with both contours drawn.
  addSegmentation(ctx, 'corner');
  addOutline(ctx, 'corner-1', Freehand.toolName, ring(ctx, CORNER), {
    segmentation: { segmentationId: 'corner', segmentIndex: 1 },
  });
  await expect.poll(() => pathsAtEvent.corner?.length).toBeGreaterThan(0);
  expect(pathsAtEvent.corner).toEqual(pathsAtEvent.corner.map(() => 2));
});
