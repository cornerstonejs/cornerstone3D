import { isShortcutEvent } from './shortcutTarget';
import { getEnabledElement, triggerEvent } from '@cornerstonejs/core';
import Events from '../../enums/Events';
import getMouseModifier from '../../eventDispatchers/shared/getMouseModifier';
import type { KeyDownEventDetail } from '../../types/EventTypes';

type Press = Pick<
  KeyDownEventDetail,
  'element' | 'renderingEngineId' | 'viewportId'
> & { consumed: boolean };
const pressed = new Map<string, Press>();
let modifierKey: number | undefined;

function detail(
  { element, renderingEngineId, viewportId }: Press,
  event: KeyboardEvent
): KeyDownEventDetail {
  const { key, keyCode, ctrlKey, shiftKey, altKey, metaKey, repeat } = event;
  return {
    element,
    renderingEngineId,
    viewportId,
    key,
    keyCode,
    ctrlKey,
    shiftKey,
    altKey,
    metaKey,
    repeat,
  };
}

function code(event: KeyboardEvent) {
  return event.code || event.key.toLowerCase();
}

/** A second key can arrive while the first one is held. Listen for release
 * on the document so moving focus cannot leave a modifier stuck. */
export default function keyListener(event: KeyboardEvent) {
  if (!isShortcutEvent(event)) return;
  const element = event.currentTarget as HTMLDivElement;
  const enabled = getEnabledElement(element);
  if (!enabled) return;
  const { viewportId, renderingEngineId } = enabled;
  const id = code(event);
  const press = {
    element,
    viewportId,
    renderingEngineId,
    consumed: !!(event.repeat && pressed.get(id)?.consumed),
  };
  pressed.set(id, press);
  modifierKey = getMouseModifier(event);
  document.addEventListener('keyup', release);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('blur', reset);
  if (!triggerEvent(element, Events.KEY_DOWN, detail(press, event)))
    press.consumed = true;
  if (press.consumed) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function release(event: KeyboardEvent) {
  const id = code(event);
  const press = pressed.get(id);
  if (!press) return;
  pressed.delete(id);
  modifierKey = getMouseModifier(event);
  if (!pressed.size) reset();
  triggerEvent(press.element, Events.KEY_UP, detail(press, event));
}

function visibility() {
  if (document.visibilityState === 'hidden') reset();
}

function reset() {
  pressed.clear();
  modifierKey = undefined;
  document.removeEventListener('keyup', release);
  document.removeEventListener('visibilitychange', visibility);
  window.removeEventListener('blur', reset);
}

export function clearKeys(element: HTMLDivElement) {
  for (const [id, press] of pressed)
    if (press.element === element) pressed.delete(id);
  if (!pressed.size) reset();
}

export function getModifierKey() {
  return modifierKey;
}
