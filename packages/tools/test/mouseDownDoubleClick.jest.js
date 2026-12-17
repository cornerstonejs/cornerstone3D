// Regression tests for issue #3222: a second press within the double-click
// timeout, with no mousemove in between, used to lose both clicks when the
// press was far away or on a different element.

jest.mock('@cornerstonejs/core', () => ({
  getEnabledElement: jest.fn(() => ({
    viewport: {
      canvasToWorld: jest.fn((canvas) => [canvas[0], canvas[1], 0]),
      getCamera: jest.fn(() => ({})),
    },
  })),
  triggerEvent: jest.fn(() => true),
  utilities: {
    deepClone: jest.fn((value) => JSON.parse(JSON.stringify(value))),
  },
}));

jest.mock('../src/eventListeners/mouse/getMouseEventPoints', () => ({
  __esModule: true,
  default: jest.fn((evt) => ({
    page: [evt.clientX, evt.clientY],
    client: [evt.clientX, evt.clientY],
    canvas: [evt.clientX, evt.clientY],
    world: [evt.clientX, evt.clientY, 0],
  })),
}));

import { triggerEvent } from '@cornerstonejs/core';
import Events from '../src/enums/Events';
import mouseDownListener, {
  mouseDoubleClickIgnoreListener,
} from '../src/eventListeners/mouse/mouseDownListener';
import mouseDoubleClickListener from '../src/eventListeners/mouse/mouseDoubleClickListener';

function makeElement() {
  const element = document.createElement('div');
  element.getBoundingClientRect = jest.fn(() => ({
    left: 0,
    top: 0,
    width: 400,
    height: 400,
  }));
  return element;
}

function mouseEvent(type, element, x, y, buttons = 1) {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: buttons === 1 ? 0 : 1,
    buttons,
  });
}

function press(element, x, y) {
  element.dispatchEvent(mouseEvent('mousedown', element, x, y, 1));
}

function release(element, x, y) {
  document.dispatchEvent(mouseEvent('mouseup', element, x, y, 0));
}

function flushPending() {
  jest.runOnlyPendingTimers();
}

function clicks() {
  return triggerEvent.mock.calls.filter(
    ([, name]) => name === Events.MOUSE_CLICK
  );
}

function downs() {
  return triggerEvent.mock.calls.filter(
    ([, name]) => name === Events.MOUSE_DOWN
  );
}

describe('mouseDownListener double-click disambiguation (issue #3222)', () => {
  let element;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    element = makeElement();
    element.addEventListener('mousedown', mouseDownListener);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('dispatches both clicks when two presses are far apart with no mousemove', () => {
    press(element, 50, 50);
    release(element, 50, 50);

    // Second press 100 ms later, far away, with no mousemove in between.
    jest.advanceTimersByTime(100);
    press(element, 300, 50);
    release(element, 300, 50);

    // Let both pending 400 ms double-click timers expire.
    jest.advanceTimersByTime(400);

    expect(clicks()).toHaveLength(2);
    expect(downs()).toHaveLength(2);
  });

  it('dispatches both clicks when the two presses are on different elements', () => {
    const other = makeElement();
    other.addEventListener('mousedown', mouseDownListener);

    press(element, 50, 50);
    release(element, 50, 50);

    jest.advanceTimersByTime(100);
    // currentTarget differs from the state element of the first press.
    press(other, 50, 50);
    release(other, 50, 50);
    jest.advanceTimersByTime(400);

    expect(clicks()).toHaveLength(2);
  });

  it('still treats two close presses on the same element as a double click', () => {
    press(element, 100, 100);
    release(element, 100, 100);

    jest.advanceTimersByTime(100);
    press(element, 101, 101);
    release(element, 101, 101);

    // Real double click: no click should be dispatched, browser emits dblclick.
    expect(clicks()).toHaveLength(0);
    expect(downs()).toHaveLength(0);
  });

  it('treats a press exactly at the 3 px tolerance as a double click', () => {
    press(element, 100, 100);
    release(element, 100, 100);

    jest.advanceTimersByTime(100);
    press(element, 103, 100);
    release(element, 103, 100);

    expect(clicks()).toHaveLength(0);
    expect(downs()).toHaveLength(0);
  });

  it('dispatches both clicks when the presses are just past the tolerance', () => {
    press(element, 100, 100);
    release(element, 100, 100);

    jest.advanceTimersByTime(100);
    press(element, 104, 100);
    release(element, 104, 100);
    jest.advanceTimersByTime(400);

    expect(clicks()).toHaveLength(2);
    expect(downs()).toHaveLength(2);
  });

  it('dispatches a single click when only one press occurs', () => {
    press(element, 100, 100);
    release(element, 100, 100);
    flushPending();

    expect(clicks()).toHaveLength(1);
    expect(downs()).toHaveLength(1);
  });

  it('ignores a native dblclick after a rejected near-miss and keeps both clicks', () => {
    element.addEventListener('dblclick', mouseDoubleClickIgnoreListener, {
      capture: true,
    });
    element.addEventListener('dblclick', mouseDoubleClickListener);

    press(element, 100, 100);
    release(element, 100, 100);

    jest.advanceTimersByTime(100);
    // (2, 2) offset: Manhattan 4, so we reject it, but Chromium can still
    // emit a native dblclick for that pair.
    press(element, 102, 102);
    release(element, 102, 102);

    const dblclick = new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      clientX: 102,
      clientY: 102,
      buttons: 0,
    });
    element.dispatchEvent(dblclick);
    expect(dblclick.defaultPrevented).toBe(true);

    jest.advanceTimersByTime(400);

    expect(clicks()).toHaveLength(2);
    expect(downs()).toHaveLength(2);
    expect(
      triggerEvent.mock.calls.filter(
        ([, name]) => name === Events.MOUSE_DOUBLE_CLICK
      )
    ).toHaveLength(0);
  });

  it('still processes a genuine double click after a rejected pair', () => {
    element.addEventListener('dblclick', mouseDoubleClickIgnoreListener, {
      capture: true,
    });
    element.addEventListener('dblclick', mouseDoubleClickListener);

    // Rejected pair first.
    press(element, 100, 100);
    release(element, 100, 100);
    jest.advanceTimersByTime(100);
    press(element, 300, 100);
    release(element, 300, 100);
    jest.advanceTimersByTime(400);

    // Then a genuine double click at the same position.
    press(element, 50, 50);
    release(element, 50, 50);
    jest.advanceTimersByTime(100);
    press(element, 50, 50);
    release(element, 50, 50);

    const dblclick = new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      clientX: 50,
      clientY: 50,
      buttons: 0,
    });
    element.dispatchEvent(dblclick);

    expect(dblclick.defaultPrevented).toBe(false);
    expect(
      triggerEvent.mock.calls.filter(
        ([, name]) => name === Events.MOUSE_DOUBLE_CLICK
      )
    ).toHaveLength(1);
    expect(clicks()).toHaveLength(2);
  });

  it('cleans up the previous press when a second press arrives without a mouseup', () => {
    const other = makeElement();
    other.addEventListener('mousedown', mouseDownListener);

    press(element, 100, 100);
    // No mouseup for the first press (pen/touch emulation, automation).
    jest.advanceTimersByTime(100);
    press(other, 200, 100);
    release(other, 200, 100);
    jest.advanceTimersByTime(400);

    // The first press is dispatched as a down (no up available), and the
    // second press still produces its own down and click.
    expect(downs()).toHaveLength(2);
    expect(clicks()).toHaveLength(1);
  });

  it('classifies the new press as a click after a long press with no mouseup', () => {
    const other = makeElement();
    other.addEventListener('mousedown', mouseDownListener);

    press(element, 100, 100);
    // 250 ms is past the 200 ms click threshold but inside the 400 ms
    // double-click window, so the first press's timer has fired already.
    jest.advanceTimersByTime(250);
    press(other, 200, 100);
    release(other, 200, 100);
    jest.advanceTimersByTime(400);

    expect(clicks()).toHaveLength(1);
    expect(
      triggerEvent.mock.calls.filter(([, name]) => name === Events.MOUSE_UP)
    ).toHaveLength(0);
  });
});
