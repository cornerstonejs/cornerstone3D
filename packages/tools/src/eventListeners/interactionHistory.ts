import { isShortcutEvent } from './keyboard/shortcutTarget';
import { released } from '../display/lifetime';
import { timelineOf } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { beforeViewChange } from '@cornerstonejs/core/utilities/viewChangeBridge';
import { utilities, type Types } from '@cornerstonejs/core';
import { clearHover, refreshDrafts } from '../display/draft';
import { cancelLastPending, hasPending } from '../display/proposals';
import { inBatch } from '../stateManagement/batchScope';
import { canMoveNode, clearNodeRedo, moveNode } from '../display/drawing';
import { follows, pauseOnPointer } from '../utilities/cine/pauseOnPointer';
import { finishInterpolation } from '../utilities/contours/interpolation/interpolationQueue';
import { connectWaitingInput, inputHeld } from './pointerState';
export { inputHeld } from './pointerState';
import {
  clickedViewport,
  flushMouseClick,
  finishMouseInput,
  clearMouseInput,
} from './mouse/mouseDownListener';
import {
  flushTouchTap,
  tappedViewport,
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

/** Code can change something in a batch too, which takes no edit. A click whose
 * picture goes there is dropped. */
function beforeChange() {
  if (!inBatch()) flushInput();
}

/** A click belongs to the picture under it. Finish it while the pane still
 * shows that picture, also when code and not the user moves on. */
function beforeView(subject: object, changes: () => boolean) {
  const panes = [clickedViewport(), tappedViewport()].filter(
    (pane) =>
      pane &&
      (pane === subject || (isDynamicVolume(subject) && follows(pane, subject)))
  );
  if (panes.length && changes()) beforeChange();
}

const isDynamicVolume = (
  subject: object
): subject is Types.IDynamicImageVolume => 'dimensionGroupNumber' in subject;

/** Remove one point or cancel an unfinished drawing in this pane. A held
 * gesture consumes the operation. False lets the application act on its
 * completed selection instead. */
export function removeLastPoint(viewport: Types.IViewport): boolean {
  if (released(viewport)) return false;
  if (inputHeld()) return true;
  flushInput();
  return moveNode(true, viewport) ?? false;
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
  if (isShortcutEvent(event) && !event.repeat && !modifiers.has(event.key))
    flushInput();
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
  const dispose = timelineOf(history).connect({
    available(undo) {
      if (inputHeld()) return false;
      return canMoveNode(undo) ?? ((undo && hasPending()) || undefined);
    },
    move(undo) {
      if (inputHeld()) return false;
      flushInput();
      // Undo takes back an action with everything that follows from it.
      finishInterpolation();
      clearHover();
      refreshDrafts();
      // Markers without a result are unfinished input, like an open drawing.
      return moveNode(undo) ?? ((undo && cancelLastPending()) || undefined);
    },
    // The storage moved there and back, and open previews were drawn on it.
    onTakenBack: () => refreshDrafts(),
    onPush: clearNodeRedo,
    onClear: clearHover,
  });
  const disconnect = [
    beforeViewChange(beforeView),
    connectWaitingInput(beforeChange),
  ];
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
    disconnect.forEach((stop) => stop());
    window.removeEventListener('keydown', beforeKey, true);
    window.removeEventListener('wheel', flushInput, true);
    window.removeEventListener('pointerdown', beforePointer, true);
    window.removeEventListener('pointercancel', lostPointer, true);
    window.removeEventListener('blur', lostFocus);
    reset();
  };
}
