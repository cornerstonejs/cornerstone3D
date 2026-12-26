import { eventTarget } from '@cornerstonejs/core';
import {
  ArrowAnnotateTool,
  cancelActiveManipulations,
  Enums,
  LivewireContourTool,
  SplineROITool,
} from '../src';
import { history } from './brushScene';
import { openTextBoxScene, shapes } from './textBoxScene';

const { ANNOTATION_MODIFIED, ANNOTATION_COMPLETED, MOUSE_DRAG, MOUSE_UP } =
  Enums.Events;
const { HandlesUpdated } = Enums.ChangeTypes;

let scene;
let element;
let tool;
let record;
let events;
const note = ({ type, detail }) =>
  detail.annotation === record && events.push([type, detail.changeType]);
const modified = [ANNOTATION_MODIFIED, HandlesUpdated];

async function open(Tool) {
  scene = await openTextBoxScene(Tool);
  ({ element, tool, record } = scene);
  events = [];
  eventTarget.addEventListener(ANNOTATION_MODIFIED, note);
  eventTarget.addEventListener(ANNOTATION_COMPLETED, note);
}

afterEach(() => {
  eventTarget.removeEventListener(ANNOTATION_MODIFIED, note);
  eventTarget.removeEventListener(ANNOTATION_COMPLETED, note);
  scene.close();
});

/** Take the text box and move it by each of the steps, in mm. */
async function holdText(...steps) {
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
  const move = async (step) => {
    element.dispatchEvent(
      event(MOUSE_DRAG, at(last.world.map((value, i) => value + step[i])))
    );
    await scene.render();
  };
  for (const step of steps) await move(step);
  const release = async () => {
    element.dispatchEvent(event(MOUSE_UP));
    await scene.render();
  };
  return { move, release };
}
async function dragText(...steps) {
  const { release } = await holdText(...steps);
  await release();
}
/** Escape ends the drag: the pointer still moves, and then lets go. */
async function escapeText(...steps) {
  const { move, release } = await holdText(...steps);
  cancelActiveManipulations(element);
  await scene.render();
  await move(RIGHT);
  await release();
}

const position = () => [...record.data.handles.textBox.worldPosition];
/** What is measured, and the result. */
const measured = () => {
  const { cachedStats, contour, handles } = record.data;
  return JSON.stringify([cachedStats, contour, handles.points]);
};
const RIGHT = [3, 0, 0];
const UP = [0, -4, 0];

// A livewire and a spline tell of a click too.
const tools = [...shapes.keys()].filter(
  (Tool) => ![LivewireContourTool, SplineROITool].includes(Tool)
);
describe.each(tools.map((Tool) => [Tool.toolName, Tool]))(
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

describe.each([...shapes.keys()].map((Tool) => [Tool.toolName, Tool]))(
  'the text box of %s, with Escape',
  (_name, Tool) => {
    beforeEach(() => open(Tool));

    it('stays where it is and tells it once', async () => {
      const before = measured();

      await escapeText(RIGHT, UP);
      expect(position()).toEqual([4, 9, 0]);
      expect(events).toEqual([modified]);
      expect(history.canUndo).toBe(true);
      expect(measured()).toBe(before);
    });
  }
);

it.each(tools.map((Tool) => [Tool.toolName, Tool]))(
  'the text box of %s tells nothing for a press that Escape ends',
  async (_name, Tool) => {
    await open(Tool);
    const before = measured();

    await escapeText();
    expect(position()).toEqual([1, 13, 0]);
    expect(events).toEqual([]);
    expect(measured()).toBe(before);
    expect(history.canUndo).toBe(false);
  }
);

it('an arrow that is waiting for its next draw sends no extra event', async () => {
  await open(ArrowAnnotateTool);
  record.invalidated = true;

  await dragText(RIGHT, UP);
  expect(events).toEqual([modified, modified]);
});

it('an arrow that is waiting for its next draw sends none for Escape', async () => {
  await open(ArrowAnnotateTool);
  record.invalidated = true;

  await escapeText(RIGHT, UP);
  expect(events).toEqual([modified, modified]);
});
