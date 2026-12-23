// Edits of annotations and segment rows with real mouse input: what the pane
// draws after each Undo and Redo. The rules themselves are in the unit tests
// of the tools (annotationSteps.jest.js).
import { afterEach, beforeEach, expect, test } from 'vitest';
import { eventTarget, utilities, type Types } from '@cornerstonejs/core';
import {
  annotation,
  ArrowAnnotateTool,
  context,
  Enums,
  LengthTool,
  PlanarFreehandContourSegmentationTool as Freehand,
  segmentation,
  SplineROITool,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import { renderAndWait, setupTools, type ToolsContext } from './harness';

const history = utilities.HistoryMemo.DefaultHistoryMemo;
const { Events, MouseBindings, SegmentationRepresentations } = Enums;
const { state } = annotation;
const recorded = { recordHistory: true };
type Point = [number, number];
let ctx: ToolsContext;
let segmentationId: string;

const frames = async (count = 3) => {
  for (let i = 0; i < count; i++)
    await new Promise((resolve) => requestAnimationFrame(resolve));
};
async function redraw() {
  await renderAndWait(ctx.element, ctx.viewport);
  await frames();
}
const mouse = (target: EventTarget, type: string, [x, y]: Point, buttons) => {
  const { left, top } = ctx.element.getBoundingClientRect();
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      view: window,
      buttons,
      clientX: x + left,
      clientY: y + top,
    })
  );
};
/** Drag with the button held. */
async function drag(points: Point[]) {
  mouse(ctx.element, 'mousedown', points[0], 1);
  for (const point of points.slice(1)) mouse(document, 'mousemove', point, 1);
  mouse(document, 'mouseup', points.at(-1), 0);
  await frames();
}
const circle = ([x, y]: Point, radius: number, n = 30): Point[] =>
  Array.from({ length: n }, (_, i) => [
    Math.round(x + radius * Math.cos((i / n) * 2 * Math.PI)),
    Math.round(y + radius * Math.sin((i / n) * 2 * Math.PI)),
  ]);

/** What the pane draws now: the box and the color of every line. */
const drawn = () =>
  [...ctx.element.querySelectorAll<SVGGraphicsElement>('svg path, svg line')]
    .map((shape) => {
      const { x, y, width, height } = shape.getBBox();
      return {
        box: [x, y, x + width, y + height].map((v) => Math.round(v)),
        color: getComputedStyle(shape).stroke,
      };
    })
    .filter(({ box: [x, y, u, v] }) => u - x + (v - y) > 20);
const boxes = () => drawn().map(({ box }) => box);

async function open(toolName: string, { interpolation = false } = {}) {
  ctx = await setupTools({
    tools: [Freehand, LengthTool, SplineROITool, ArrowAnnotateTool],
    viewport: { width: 400, height: 400, stack: { count: 5 } },
  });
  segmentationId = 'rows-' + utilities.uuidv4();
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: { type: SegmentationRepresentations.Contour },
    },
  ]);
  context
    .forViewport(ctx.viewport)
    .configure({ activeSegmentationId: segmentationId });
  const { toolGroup } = ctx;
  toolGroup.setToolConfiguration(Freehand.toolName, {
    interpolation: { enabled: interpolation },
  });
  toolGroup.setToolEnabled(SplineROITool.toolName);
  toolGroup.setToolActive(toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });
  await redraw();
  history.clear();
}
async function go(index: number) {
  await (ctx.viewport as Types.IStackViewport).setImageIdIndex(index);
  await redraw();
}
const rows = () =>
  Object.keys(
    segmentation.state.getSegmentation(segmentationId).segments
  ).filter(Number);
const on = (slice: number) =>
  state
    .getAllAnnotations()
    .filter(({ metadata }) => metadata.sliceIndex === slice);
const world = (points: Point[]) =>
  points.map((point) => ctx.viewport.canvasToWorld(point));

/** Undo and Redo twice, and compare what is drawn. */
async function replays(before: unknown, after: unknown, look: () => unknown) {
  for (let round = 0; round < 2; round++) {
    expect(history.undo()).toBe(true);
    await redraw();
    expect(look()).toEqual(before);
    expect(history.redo()).toBe(true);
    await redraw();
    expect(look()).toEqual(after);
  }
}

beforeEach(() => {
  history.size = 50;
});
afterEach(() => {
  segmentation.removeAllSegmentations();
  ctx?.cleanup();
  history.clear();
});

test('the first contour of a number creates its segment, and Undo takes both', async () => {
  await open(Freehand.toolName);
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 4);
  const look = () => [rows(), boxes()];
  const before = look();
  expect(before).toEqual([['1'], []]);
  await drag(circle([200, 200], 60));
  await redraw();
  const after = look();
  expect(after[0]).toEqual(['1', '4']);
  expect(after[1]).toHaveLength(1);
  await replays(before, after, look);
});

test('Escape during that drawing leaves no segment behind', async () => {
  await open(Freehand.toolName);
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 4);
  const [first, ...rest] = circle([200, 200], 60);
  mouse(ctx.element, 'mousedown', first, 1);
  for (const point of rest.slice(0, 12)) mouse(document, 'mousemove', point, 1);
  ctx.toolGroup.getToolInstance(Freehand.toolName).cancel(ctx.element);
  mouse(document, 'mouseup', rest[12], 0);
  await redraw();
  expect([rows(), boxes(), history.canUndo]).toEqual([['1'], [], false]);
});

test('a patch of one end moves the drawn slice between them, and back', async () => {
  await open(Freehand.toolName, { interpolation: true });
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
  await drag(circle([200, 200], 60));
  await go(4);
  await drag(circle([200, 200], 60));
  await go(2);
  const before = boxes();
  expect(before).toHaveLength(1);
  const [end] = on(4);
  const { contour } = end.data;
  const [from, to] = world([
    [0, 0],
    [40, 0],
  ]);
  const shift = to.map((value, axis) => value - from[axis]);
  state.updateAnnotationData(
    end.annotationUID,
    {
      contour: {
        ...contour,
        polyline: contour.polyline.map(
          (point) => point.map((v, axis) => v + shift[axis]) as Types.Point3
        ),
      },
    },
    recorded
  );
  await redraw();
  const after = boxes();
  // Half way between the ends it moves by half of the 40 pixels.
  expect(after).toHaveLength(1);
  expect(Math.abs(after[0][0] - before[0][0] - 20)).toBeLessThan(4);
  await replays(before, after, boxes);
});

test('a new color of a segment shows, and goes with Undo', async () => {
  await open(Freehand.toolName);
  segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 1);
  await drag(circle([200, 200], 60));
  await redraw();
  const before = drawn();
  segmentation.updateSegment(
    { segmentationId, segmentIndex: 1 },
    { color: [12, 200, 34, 255] }
  );
  await redraw();
  const after = drawn();
  expect(after[0].color).toBe('rgb(12, 200, 34)');
  expect(after[0].color).not.toBe(before[0].color);
  await replays(before, after, drawn);
});

test('a spline draws the curve of each type', async () => {
  await open(LengthTool.toolName);
  const points = world([
    [120, 120],
    [280, 130],
    [260, 280],
    [130, 250],
  ]);
  state.addAnnotation(
    {
      annotationUID: 'curve',
      metadata: {
        ...ctx.viewport.getViewReference(),
        toolName: SplineROITool.toolName,
      },
      data: {
        label: '',
        handles: { points, activeHandleIndex: null },
        contour: { closed: true, polyline: points },
        spline: { type: SplineROITool.SplineTypes.CatmullRom, resolution: 20 },
      },
    } as unknown as ToolTypes.Annotation,
    { viewport: ctx.viewport }
  );
  await redraw();
  const before = boxes();
  state.updateAnnotationData(
    'curve',
    { spline: { type: SplineROITool.SplineTypes.BSpline, resolution: 20 } },
    recorded
  );
  await redraw();
  const after = boxes();
  expect(after).not.toEqual(before);
  await replays(before, after, boxes);
});

test('new points alone move a drawn length, and Undo returns its moved text', async () => {
  await open(LengthTool.toolName);
  await drag([
    [100, 100],
    [180, 140],
    [260, 180],
  ]);
  await redraw();
  const [line] = on(0);
  const { handles } = line.data;
  const text = world([[300, 300]])[0];
  Object.assign(handles.textBox, { hasMoved: true, worldPosition: text });
  await redraw();
  const before = boxes();
  const place = () => line.data.handles.textBox.worldPosition;
  state.updateAnnotationData(
    line.annotationUID,
    {
      handles: {
        points: world([
          [60, 300],
          [160, 320],
        ]),
      } as ToolTypes.Annotation['data']['handles'],
    },
    recorded
  );
  await redraw();
  const after = boxes();
  expect(after).not.toEqual(before);
  expect(after.length).toBeGreaterThan(0);
  expect(history.undo()).toBe(true);
  await redraw();
  expect(boxes()).toEqual(before);
  expect(place()).toEqual(text);
  expect(history.redo()).toBe(true);
  await redraw();
  expect(boxes()).toEqual(after);
});

test('an edit that follows the label of a new arrow is the step after it', async () => {
  await open(ArrowAnnotateTool.toolName);
  let reply: (label?: string) => void;
  ctx.toolGroup.setToolConfiguration(ArrowAnnotateTool.toolName, {
    getTextCallback: (callback) => (reply = callback),
  });
  await drag([
    [100, 100],
    [180, 140],
    [260, 180],
  ]);
  const complete = ({ detail }: CustomEvent) =>
    state.updateAnnotationData(
      detail.annotation.annotationUID,
      { finding: 'nodule' },
      recorded
    );
  eventTarget.addEventListenerOnce(
    Events.ANNOTATION_COMPLETED,
    complete as unknown as EventListener
  );
  reply('Arrow');
  await redraw();
  const look = () =>
    state
      .getAllAnnotations()
      .map(({ data }) => [data.label ?? data.text, data.finding]);
  expect(look()).toEqual([['Arrow', 'nodule']]);
  expect(history.undo()).toBe(true);
  expect(look()).toEqual([['Arrow', undefined]]);
  expect(history.undo()).toBe(true);
  await redraw();
  expect([look(), boxes()]).toEqual([[], []]);
  expect(history.redo(2)).toBe(true);
  expect(look()).toEqual([['Arrow', 'nodule']]);
});
