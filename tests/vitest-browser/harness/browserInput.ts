// Mouse, wheel, trackpad and finger input as the browser gets it from the
// system: through the DevTools protocol, so the page makes the pointer, mouse,
// touch and wheel events itself, with their order and their default actions.
// Chromium only.

import { cdp } from 'vitest/browser';

type Point = [number, number];
type Session = {
  send(method: string, params: Record<string, unknown>): Promise<unknown>;
};

const BUTTONS = { left: 1, right: 2, middle: 4 } as const;
const MODIFIERS = { Alt: 1, Control: 2, Shift: 8 } as const;

type Modifier = keyof typeof MODIFIERS;

const send = (method: string, params: Record<string, unknown>) =>
  (cdp() as unknown as Session).send(method, params);

const frame = () => new Promise(requestAnimationFrame);

/** A point of an element in the coordinates of the whole browser page. */
function toPage(element: Element, [x, y]: Point) {
  const { left, top } = element.getBoundingClientRect();
  const page = window.frameElement?.getBoundingClientRect();

  return { x: x + left + (page?.left ?? 0), y: y + top + (page?.top ?? 0) };
}

const maskOf = (keys: Modifier[] = []) =>
  keys.reduce((mask, key) => mask | MODIFIERS[key], 0);

/**
 * Turns the wheel, or moves two fingers on a trackpad, over a point.
 *
 * @param deltaY - The distance of each event in pixels: 100 and more for a
 * notch of a wheel, a few pixels for a trackpad.
 * @param options.pinch - The browser reports a trackpad pinch as wheel events
 * with ctrlKey, without the key.
 * @param options.keys - Keys that are held down.
 */
export async function wheel(
  element: Element,
  point: Point,
  deltaY: number,
  options: { times?: number; pinch?: boolean; keys?: Modifier[] } = {}
): Promise<void> {
  const { times = 1, pinch = false, keys = [] } = options;

  await withKeys(keys, async () => {
    for (let time = 0; time < times; time++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...toPage(element, point),
        deltaX: 0,
        deltaY,
        modifiers: maskOf(pinch ? ['Control'] : keys),
      });
      await frame();
    }
  });
}

/** Presses a mouse button at a point, moves to another one and lets go. */
export async function drag(
  element: Element,
  from: Point,
  to: Point,
  options: {
    button?: keyof typeof BUTTONS;
    keys?: Modifier[];
    steps?: number;
  } = {}
): Promise<void> {
  const { button = 'left', keys = [], steps = 4 } = options;
  const mouse = (type: string, point: Point, buttons: number) =>
    send('Input.dispatchMouseEvent', {
      type,
      ...toPage(element, point),
      button,
      buttons,
      clickCount: 1,
      modifiers: maskOf(keys),
    });

  await withKeys(keys, async () => {
    await mouse('mouseMoved', from, 0);
    await mouse('mousePressed', from, BUTTONS[button]);

    for (let step = 1; step <= steps; step++) {
      await mouse(
        'mouseMoved',
        [0, 1].map(
          (axis) => from[axis] + ((to[axis] - from[axis]) * step) / steps
        ) as Point,
        BUTTONS[button]
      );
      await frame();
    }
    await mouse('mouseReleased', to, 0);
  });
}

/** Puts fingers down, moves them along their lines and lifts them. */
export async function fingers(
  element: Element,
  lines: [from: Point, to: Point][],
  steps = 5
): Promise<void> {
  const touch = (type: string, share?: number) =>
    send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        share === undefined
          ? []
          : lines.map(([from, to], id) => ({
              id,
              ...toPage(element, [
                from[0] + (to[0] - from[0]) * share,
                from[1] + (to[1] - from[1]) * share,
              ]),
            })),
    });

  await touch('touchStart', 0);
  for (let step = 1; step <= steps; step++) {
    await touch('touchMove', step / steps);
    await frame();
  }
  await touch('touchEnd');
}

async function withKeys(keys: Modifier[], act: () => Promise<void>) {
  const press = (type: string, key: Modifier) =>
    send('Input.dispatchKeyEvent', { type, key, code: `${key}Left` });

  for (const key of keys) {
    await press('keyDown', key);
  }
  try {
    await act();
  } finally {
    for (const key of keys) {
      await press('keyUp', key);
    }
  }
}
