import { eventTarget } from '@cornerstonejs/core';
import {
  addTool,
  AngleTool,
  annotation,
  ArrowAnnotateTool,
  BidirectionalTool,
  CircleROITool,
  CobbAngleTool,
  EllipticalROITool,
  Enums,
  HeightTool,
  LengthTool,
  PlanarFreehandROITool,
  RectangleROITool,
  ToolGroupManager,
  UltrasoundDirectionalTool,
  utilities,
} from '../src';
import { history, openBrushScene } from './brushScene';

const { ANNOTATION_MODIFIED, ANNOTATION_COMPLETED, MOUSE_DRAG, MOUSE_UP } =
  Enums.Events;
const { HandlesUpdated } = Enums.ChangeTypes;

/** Points on the 16 x 16 image with pixels of 1 mm. */
const shapes = new Map([
  [AngleTool, '3,3 6,6 9,3'],
  [ArrowAnnotateTool, '3,5 9,5'],
  [BidirectionalTool, '3,6 9,6 6,5 6,7'],
  [CircleROITool, '6,6 6,3 6,9 3,6 9,6'],
  [CobbAngleTool, '3,3 9,3 3,7 9,8'],
  [EllipticalROITool, '6,3 6,9 4,6 8,6'],
  [HeightTool, '5,3 5,9'],
  [LengthTool, '3,5 9,5'],
  [PlanarFreehandROITool, '3,3 9,3 9,9 3,9'],
  [RectangleROITool, '3,3 9,3 3,9 9,9'],
  [UltrasoundDirectionalTool, '3,5 9,5'],
]);

let scene;
let element;
let tool;
let record;
let events;
const note = ({ type, detail }) =>
  detail.annotation === record && events.push([type, detail.changeType]);
const modified = [ANNOTATION_MODIFIED, HandlesUpdated];

async function open(Tool) {
  addTool(Tool);
  scene = await openBrushScene();
  element = scene.viewport.element;
  const group = ToolGroupManager.getToolGroup(scene.key);
  group.addTool(Tool.toolName, {
    calculateStats: true,
    getTextCallback: (done) => done('text'),
  });
  group.setToolPassive(Tool.toolName);
  tool = group.getToolInstance(Tool.toolName);
  const points = shapes
    .get(Tool)
    .split(' ')
    .map((point) => [...point.split(',').map(Number), 0]);
  const isContour = Tool === PlanarFreehandROITool;
  record = {
    annotationUID: `text-of-${Tool.toolName}`,
    highlighted: false,
    isVisible: true,
    invalidated: true,
    metadata: {
      toolName: Tool.toolName,
      ...scene.viewport.getViewReference(),
    },
    data: {
      label: '',
      text: 'text',
      cachedStats: {},
      ...(isContour && { contour: { closed: true, polyline: points } }),
      handles: {
        points: isContour ? [] : points,
        activeHandleIndex: null,
        textBox: { hasMoved: true, worldPosition: [1, 13, 0] },
      },
    },
  };
  annotation.state.addAnnotation(record, { viewport: scene.viewport });
  await render();
  await new Promise((resolve) => setTimeout(resolve, 150));
  record.invalidated = false;
  events = [];
  eventTarget.addEventListener(ANNOTATION_MODIFIED, note);
  eventTarget.addEventListener(ANNOTATION_COMPLETED, note);
}

async function render() {
  utilities.triggerAnnotationRender([scene.viewport]);
  await scene.rendered();
}

afterEach(() => {
  eventTarget.removeEventListener(ANNOTATION_MODIFIED, note);
  eventTarget.removeEventListener(ANNOTATION_COMPLETED, note);
  annotation.state.removeAllAnnotations();
  scene.close();
});

/** Take the text box and move it by each of the steps, in mm. */
async function dragText(...steps) {
  const { textBox } = record.data.handles;
  const at = (world) => {
    const canvas = scene.viewport.worldToCanvas(world);
    return { page: canvas, client: canvas, canvas, world };
  };
  let last = at([2, 13, 0]);
  const event = (type, points = last) => {
    const detail = {
      element,
      viewportId: scene.viewport.id,
      renderingEngineId: scene.viewport.renderingEngineId,
      startPoints: last,
      lastPoints: last,
      currentPoints: points,
      deltaPoints: {
        canvas: points.canvas.map((value, i) => value - last.canvas[i]),
        world: points.world.map((value, i) => value - last.world[i]),
      },
      event: { timeStamp: 1, preventDefault() {}, stopPropagation() {} },
    };
    last = points;
    return new CustomEvent(type, { cancelable: true, detail });
  };
  tool.handleSelectedCallback(event('press'), record, textBox, 'mouse');
  for (const step of steps) {
    element.dispatchEvent(
      event(MOUSE_DRAG, at(last.world.map((value, i) => value + step[i])))
    );
    await render();
  }
  element.dispatchEvent(event(MOUSE_UP));
  await render();
}

const position = () => [...record.data.handles.textBox.worldPosition];
/** What is measured, and the result. */
const measured = () => {
  const { cachedStats, contour, handles } = record.data;
  return JSON.stringify([cachedStats, contour, handles.points]);
};
const RIGHT = [3, 0, 0];
const UP = [0, -4, 0];

describe.each([...shapes.keys()].map((Tool) => [Tool.toolName, Tool]))(
  'the text box of %s',
  (_name, Tool) => {
    beforeEach(() => open(Tool));

    it('tells once that it moved, for each drag', async () => {
      const before = measured();

      await dragText(RIGHT, UP);
      expect(position()).toEqual([4, 9, 0]);
      expect(events).toEqual([modified]);
      expect(history.canUndo).toBe(true);

      events = [];
      await dragText(UP);
      expect(position()).toEqual([4, 5, 0]);
      expect(events).toEqual([modified]);
      expect(measured()).toBe(before);
      expect(record.invalidated).toBe(false);
    });

    it('tells nothing for a click', async () => {
      const before = measured();

      await dragText();
      expect(position()).toEqual([1, 13, 0]);
      expect(events).toEqual([]);
      expect(measured()).toBe(before);
      expect(history.canUndo).toBe(false);
    });
  }
);

it('an arrow that is waiting for its next draw sends no extra event', async () => {
  await open(ArrowAnnotateTool);
  record.invalidated = true;

  await dragText(RIGHT, UP);
  expect(events).toEqual([modified, modified]);
});
