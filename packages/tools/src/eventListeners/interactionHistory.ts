import { utilities } from '@cornerstonejs/core';
import { choosePreviewStep, clearPreviewSteps } from '../display/previewSteps';
import { clearHover, dropUntouchedPredictions } from '../display/draft';
import { canMoveNode, clearNodeRedo, moveNode } from '../display/drawing';
import { pauseOnPointer } from '../utilities/cine/pauseOnPointer';
import { inputHeld } from './pointerState';
export { inputHeld } from './pointerState';
import {
  flushMouseClick,
  finishMouseInput,
  clearMouseInput,
} from './mouse/mouseDownListener';
import {
  flushTouchTap,
  finishTouchInput,
  clearTouchInput,
} from './touch/touchStartListener';

const history = utilities.HistoryMemo.DefaultHistoryMemo;

// Resolve the click which is waiting for a possible double click before a
// subsequent key or programmatic undo. Keep a held drag intact until lift.
export function flushInput() {
  flushMouseClick();
  flushTouchTap();
}

/** Handle Backspace or Delete before removing selected annotations.
 * Returns true when a held drag consumes the key or a drawing handles it.
 * Returns false when the application can delete its selection.
 */
export function handleBackspace(): boolean {
  if (inputHeld()) return true;
  flushInput();
  return moveNode(true) ?? false;
}

const modifiers = new Set([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
  'Symbol',
  'SymbolLock',
  'Hyper',
  'Super',
]);

function beforeKey(event: KeyboardEvent) {
  if (!event.repeat && !modifiers.has(event.key)) flushInput();
}

// A second press in another pane or on a panel cannot be the second click
// of this pair. Finish the first before that panel reads the measurement.
function beforePointer(event: PointerEvent) {
  flushMouseClick(event);
  flushTouchTap(event);
  pauseOnPointer(event);
}

export function finishInput(element?: HTMLDivElement) {
  finishMouseInput(element);
  finishTouchInput(element);
}

function lostPointer(event: PointerEvent) {
  if (event.pointerType === 'touch') finishTouchInput();
  else finishMouseInput();
}
const lostFocus = () => finishInput();

export function installInteractionHistory() {
  const dispose = history.intercept({
    available: (undo) => (inputHeld() ? false : canMoveNode(undo)),
    move(undo) {
      if (inputHeld()) return false;
      flushInput();
      clearHover();
      return moveNode(undo);
    },
    choose: choosePreviewStep,
    beforeRestore(undo) {
      if (!undo) dropUntouchedPredictions();
    },
    onPush() {
      clearNodeRedo();
      clearPreviewSteps(true);
    },
    onClear() {
      clearHover();
      clearPreviewSteps();
    },
  });
  const reset = () => {
    clearMouseInput();
    clearTouchInput();
  };
  window.addEventListener('keydown', beforeKey, true);
  window.addEventListener('wheel', flushInput, true);
  window.addEventListener('pointerdown', beforePointer, true);
  window.addEventListener('pointercancel', lostPointer, true);
  window.addEventListener('blur', lostFocus);
  return () => {
    dispose();
    window.removeEventListener('keydown', beforeKey, true);
    window.removeEventListener('wheel', flushInput, true);
    window.removeEventListener('pointerdown', beforePointer, true);
    window.removeEventListener('pointercancel', lostPointer, true);
    window.removeEventListener('blur', lostFocus);
    reset();
  };
}
