import {
  addTool,
  annotation,
  Enums,
  ProbeTool,
  ToolGroupManager,
} from '../src';
import { inputHeld } from '../src/eventListeners/pointerState';
import { openBrushScene } from './brushScene';

// Two presses within 400 ms can be a double click. Pens, remote desktops and
// scripts can send them with no mousemove between them, without a click count
// (`detail` is 0), or without the mouseup of the first one.

const { MOUSE_DOWN, MOUSE_DRAG, MOUSE_UP, MOUSE_CLICK, MOUSE_DOUBLE_CLICK } =
  Enums.Events;
const A = [40, 50];
const B = [120, 50];
/** Longer than a click waits for a second one. */
const DELIVERED = 500;

let scenes;
let received;

beforeAll(() => addTool(ProbeTool));

async function openPane() {
  const scene = await openBrushScene();
  const { element } = scene.viewport;
  const group = ToolGroupManager.getToolGroup(scene.key);
  group.addTool(ProbeTool.toolName);
  group.setToolActive(ProbeTool.toolName, { bindings: [{ mouseButton: 1 }] });
  for (const name of [
    MOUSE_DOWN,
    MOUSE_DRAG,
    MOUSE_UP,
    MOUSE_CLICK,
    MOUSE_DOUBLE_CLICK,
  ])
    element.addEventListener(name, ({ type, detail }) =>
      received.push([type, ...detail.currentPoints.client])
    );
  scenes.push(scene);
  return element;
}

let pane;
beforeEach(async () => {
  scenes = [];
  received = [];
  pane = await openPane();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.advanceTimersByTime(DELIVERED);
  // No press may leave the input held.
  expect(inputHeld()).toBe(false);
  jest.useRealTimers();
  annotation.state.removeAllAnnotations();
  scenes.forEach((scene) => scene.close());
});

function mouse(type, target, [x, y], options) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    buttons: type === 'mousedown' ? 1 : 0,
    ...options,
  });
  target.dispatchEvent(event);
  return event;
}
const press = (at, options, element = pane) =>
  mouse('mousedown', element, at, options);
const release = (at, options, element = pane) =>
  mouse('mouseup', element, at, options);
function click(at, options, element = pane) {
  press(at, options, element);
  release(at, { ...options, buttons: 0 }, element);
}
const wait = (ms) => jest.advanceTimersByTime(ms);
const deliver = () => wait(DELIVERED);
const clickAt = (at) => [
  [MOUSE_DOWN, ...at],
  [MOUSE_CLICK, ...at],
];
const probes = () => annotation.state.getAllAnnotations().length;

describe('two presses with a mouseup and without a click count', () => {
  it('are two clicks when they are far apart', () => {
    click(A);
    wait(100);
    click(B);
    deliver();

    expect(received).toEqual([...clickAt(A), ...clickAt(B)]);
    expect(probes()).toBe(2);
  });

  it.each([
    ['at the tolerance', [A[0] + 3, A[1]], 0],
    ['past the tolerance', [A[0] + 4, A[1]], 2],
    ['past the tolerance along both axes', [A[0] + 2, A[1] + 2], 2],
  ])('compares their places: %s', (_name, second, clicks) => {
    click(A);
    wait(100);
    click(second);
    deliver();

    expect(received.filter(([type]) => type === MOUSE_CLICK)).toHaveLength(
      clicks
    );
  });

  it('are two clicks in two panes', async () => {
    jest.useRealTimers();
    const other = await openPane();
    jest.useFakeTimers();
    click(A);
    wait(100);
    click(A, {}, other);
    deliver();

    expect(received).toEqual([...clickAt(A), ...clickAt(A)]);
  });

  it('are two clicks with two buttons', () => {
    click(A);
    wait(100);
    click(A, { buttons: 2, button: 2 });
    deliver();

    expect(received).toEqual([...clickAt(A), ...clickAt(A)]);
  });

  it('keep three quick clicks at three places', () => {
    const C = [80, 120];
    click(A);
    wait(100);
    click(B);
    wait(100);
    click(C);
    deliver();

    expect(received).toEqual([...clickAt(A), ...clickAt(B), ...clickAt(C)]);
    expect(probes()).toBe(3);
  });
});

describe('a double click', () => {
  it.each([
    ['with a click count', { detail: 1 }, { detail: 2 }],
    ['without a click count', {}, {}],
  ])('sends one double click and no click %s', (_name, first, second) => {
    click(A, first);
    wait(100);
    click(A, second);
    const event = mouse('dblclick', pane, A);
    deliver();

    expect(event.defaultPrevented).toBe(false);
    expect(received).toEqual([[MOUSE_DOUBLE_CLICK, ...A]]);
    expect(probes()).toBe(0);
  });

  it('keeps the count of the browser over the distance', () => {
    click(A, { detail: 1 });
    wait(100);
    click([A[0] + 4, A[1]], { detail: 2 });
    deliver();

    expect(received).toEqual([]);
  });

  it('is ignored for two presses that were taken as two clicks', () => {
    const near = [A[0] + 2, A[1] + 2];
    click(A);
    wait(100);
    click(near);
    const event = mouse('dblclick', pane, near);
    deliver();

    expect(event.defaultPrevented).toBe(true);
    expect(received).toEqual([...clickAt(A), ...clickAt(near)]);
  });

  it('still counts right after a click at another place', () => {
    click(A);
    wait(100);
    click(B);
    wait(100);
    click(B);
    const event = mouse('dblclick', pane, B);
    deliver();

    expect(event.defaultPrevented).toBe(false);
    expect(received).toEqual([...clickAt(A), [MOUSE_DOUBLE_CLICK, ...B]]);
  });
});

describe('a second press when the first mouseup never came', () => {
  it.each([
    ['without a click count', {}],
    ['with a click count', { detail: 1 }],
  ])('keeps both clicks %s', (_name, options) => {
    press(A, options);
    wait(100);
    click(B, options);
    deliver();

    expect(received).toEqual([...clickAt(A), ...clickAt(B)]);
    expect(probes()).toBe(2);
  });

  it('keeps the modifier keys of the first press', () => {
    const shift = [];
    for (const type of [MOUSE_DOWN, MOUSE_CLICK])
      pane.addEventListener(type, ({ detail }) =>
        shift.push(detail.event.shiftKey)
      );
    press(A, { shiftKey: true });
    wait(100);
    click(B);
    deliver();

    expect(shift).toEqual([true, true, false, false]);
  });

  it('ends a first press that was too long for a click', () => {
    press(A);
    wait(250);
    click(B);
    deliver();

    expect(received).toEqual([
      [MOUSE_DOWN, ...A],
      [MOUSE_UP, ...A],
      ...clickAt(B),
    ]);
    expect(probes()).toBe(2);
  });

  it('ends a drag at its last place', () => {
    press(A);
    mouse('mousemove', document, [60, 70], { buttons: 1 });
    wait(1000);
    click(B);
    deliver();

    expect(received).toEqual([
      [MOUSE_DOWN, ...A],
      [MOUSE_DRAG, 60, 70],
      [MOUSE_UP, 60, 70],
      ...clickAt(B),
    ]);
  });

  it('keeps both clicks in two panes', async () => {
    jest.useRealTimers();
    const other = await openPane();
    jest.useFakeTimers();
    press(A);
    wait(100);
    click(B, {}, other);
    deliver();

    expect(received).toEqual([...clickAt(A), ...clickAt(B)]);
  });
});

it('still takes a second button that joins the first as one press', () => {
  press(A);
  wait(50);
  press(A, { buttons: 3, button: 2 });
  release(A, { buttons: 1 });
  deliver();

  expect(received).toEqual(clickAt(A));
});
