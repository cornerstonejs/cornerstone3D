import { getEnabledElement } from '@cornerstonejs/core';
import { Events } from '../src/enums';
import addEnabledElement from '../src/store/addEnabledElement';
import removeEnabledElement from '../src/store/removeEnabledElement';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

const { MOUSE_DOWN, MOUSE_MOVE, MOUSE_CLICK, MOUSE_UP } = Events;
const { TOUCH_START, TOUCH_END, TOUCH_TAP } = Events;

// After a tap the browser also sends the mouse events of a click at the same
// place. A tool that took them placed several points with one tap.
describe('the mouse events that a browser sends after a tap', () => {
  const ids = { viewportId: 'pane', renderingEngineId: 'engine' };
  let element;
  let viewport;
  let received;

  beforeEach(() => {
    jest.useFakeTimers();
    element = document.createElement('div');
    const child = document.createElement('div');
    child.className = 'viewport-element';
    element.append(child);
    document.body.append(element);
    viewport = {
      id: ids.viewportId,
      renderingEngineId: ids.renderingEngineId,
      element,
      canvasToWorld: ([x, y]) => [x, y, 0],
    };
    getEnabledElement.mockReturnValue({ viewport, ...ids });
    addEnabledElement({ detail: { element, ...ids } });
    received = [];
    for (const name of [
      MOUSE_DOWN,
      MOUSE_MOVE,
      MOUSE_CLICK,
      MOUSE_UP,
      TOUCH_START,
      TOUCH_END,
      TOUCH_TAP,
    ])
      element.addEventListener(name, ({ type }) => received.push(type));
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    removeEnabledElement({ detail: { element, viewport, ...ids } });
    element.remove();
    jest.useRealTimers();
  });

  function touch(type, x, y) {
    const point = { clientX: x, clientY: y, pageX: x, pageY: y };
    const event = new Event(type, { bubbles: true, cancelable: true });
    const touches = type === 'touchend' ? [] : [point];
    element.dispatchEvent(
      Object.assign(event, { touches, changedTouches: [point] })
    );
  }

  function mouse(type, x, y) {
    element.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        buttons: type === 'mousedown' ? 1 : 0,
        detail: 1,
        clientX: x,
        clientY: y,
      })
    );
  }

  function click(x, y) {
    mouse('mousemove', x, y);
    mouse('mousedown', x, y);
    mouse('mouseup', x, y);
    jest.advanceTimersByTime(500);
  }

  it('do not reach the tools', () => {
    touch('touchstart', 40, 50);
    touch('touchend', 40, 50);
    click(40, 50);

    expect(received).toEqual([TOUCH_START, TOUCH_END, TOUCH_TAP]);
  });

  it('do not stop a real mouse later', () => {
    touch('touchstart', 40, 50);
    touch('touchend', 40, 50);
    click(40, 50);
    jest.advanceTimersByTime(3000);
    received.length = 0;

    click(60, 70);

    // A short press ends with a click event, a long one with an up event.
    expect(received).toEqual([MOUSE_MOVE, MOUSE_DOWN, MOUSE_CLICK]);
  });
});
