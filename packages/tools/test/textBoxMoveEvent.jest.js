import { eventTarget } from '@cornerstonejs/core';
import { ArrowAnnotateTool, Enums, LivewireContourTool } from '../src';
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
    await scene.render();
  }
  element.dispatchEvent(event(MOUSE_UP));
  await scene.render();
}

const position = () => [...record.data.handles.textBox.worldPosition];
/** What is measured, and the result. */
const measured = () => {
  const { cachedStats, contour, handles } = record.data;
  return JSON.stringify([cachedStats, contour, handles.points]);
};
const RIGHT = [3, 0, 0];
const UP = [0, -4, 0];

// A livewire tells of a click too.
const tools = [...shapes.keys()].filter((Tool) => Tool !== LivewireContourTool);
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

it('an arrow that is waiting for its next draw sends no extra event', async () => {
  await open(ArrowAnnotateTool);
  record.invalidated = true;

  await dragText(RIGHT, UP);
  expect(events).toEqual([modified, modified]);
});
