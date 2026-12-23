import { utilities } from '@cornerstonejs/core';

type Pointer = 'mouse' | 'touch';
const waiting = new Set<() => void>();
export function afterRelease(callback: () => void) {
  if (!inputHeld()) callback();
  else waiting.add(callback);
  return () => waiting.delete(callback);
}
let finishWaiting: (() => void) | undefined;
/** The input handling says how it delivers a click or a tap that waits for a
 * possible second one. */
export function connectWaitingInput(finish: () => void) {
  finishWaiting = finish;
  return () => {
    if (finishWaiting === finish) finishWaiting = undefined;
  };
}
/** Call it before something changes what a click means, such as the active
 * segment: a click that still waits belongs to what was there before. */
export const finishWaitingInput = () => finishWaiting?.();

const held = new Set<Pointer>();
export const inputHeld = () => held.size > 0;

/** A stroke publishes its edit before mouseup or touchend dispatch returns.
 * Refresh undo buttons on release even if the gesture added no history. */
export function setPointerHeld(which: Pointer, down: boolean) {
  const wasHeld = inputHeld();
  if (down) held.add(which);
  else held.delete(which);
  if (wasHeld && !inputHeld()) {
    for (const callback of [...waiting]) {
      waiting.delete(callback);
      callback();
    }
  }
  if (wasHeld !== inputHeld())
    utilities.HistoryMemo.DefaultHistoryMemo.notify();
}
