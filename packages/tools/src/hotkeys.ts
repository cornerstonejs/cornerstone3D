import { getEnabledElement, utilities, type Types } from '@cornerstonejs/core';
import { context } from './display';
import { released } from './display/lifetime';
import { getPreview } from './display/interactions';
import {
  inputHeld,
  removeLastPoint,
} from './eventListeners/interactionHistory';
import { isShortcutEvent } from './eventListeners/keyboard/shortcutTarget';

type Context = Readonly<{ viewport: Types.IViewport; event: KeyboardEvent }>;
type Callback = (context: Context) => unknown;
type Action = 'undo' | 'redo' | 'cancel' | 'accept' | 'removeLastPoint';
type Binding = Action | Callback | { run: Callback; repeat?: boolean };
type Bindings = Readonly<Record<string, Binding>>;

const defaults = Object.freeze({
  'Mod+Z': 'undo',
  'Mod+Shift+Z': 'redo',
  'Ctrl+Y': 'redo',
  Escape: 'cancel',
  Enter: 'accept',
  Backspace: 'removeLastPoint',
  Delete: 'removeLastPoint',
  // A reader can keep Shift down while drawing a hole.
  'Shift+Backspace': 'removeLastPoint',
  'Shift+Delete': 'removeLastPoint',
} as const);
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const actions: Record<Action, Callback> = {
  undo: () => history.undo(),
  redo: () => history.redo(),
  cancel: ({ viewport }) => {
    const pending = getPreview(viewport);
    return context.forViewport(viewport).cancel() || !!pending;
  },
  accept: ({ viewport }) => {
    const pending = getPreview(viewport);
    if (!pending) return false;
    pending.accept();
    return true;
  },
  removeLastPoint: ({ viewport }) => removeLastPoint(viewport),
};

const listeners = new WeakMap<HTMLElement, () => void>();

function shortcut(key: string, modifiers: string[]) {
  return [...modifiers.sort(), key.toLowerCase()].join('+');
}

function compile(bindings: Bindings) {
  const mod = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? 'meta' : 'ctrl';
  const map = new Map<string, { run: Callback; repeat?: boolean }>();
  for (const [chord, action] of Object.entries(bindings)) {
    const name = chord.toLowerCase();
    // A plus is a key in its own right. The last two characters in
    // "Mod++" are the separator followed by the literal key.
    const parts =
      name === '+'
        ? ['+']
        : name.endsWith('++')
          ? [...name.slice(0, -2).split('+'), '+']
          : name.split('+');
    const key = parts.pop();
    const modifiers = parts.map((m) => (m === 'mod' ? mod : m));
    const command =
      typeof action === 'object'
        ? action
        : {
            run:
              typeof action === 'function'
                ? action
                : Object.hasOwn(actions, action)
                  ? actions[action]
                  : undefined,
          };
    if (
      !key ||
      !command ||
      typeof command.run !== 'function' ||
      modifiers.some((m) => !['meta', 'ctrl', 'alt', 'shift'].includes(m)) ||
      new Set(modifiers).size !== modifiers.length
    ) {
      throw new Error('Invalid shortcut ' + chord);
    }
    map.set(shortcut(key, modifiers), command);
  }
  return map;
}

/**
 * Install one shortcut map on a standalone viewer. Keys bubble from the
 * focused viewport. Pass a replacement map or spread hotkeys.defaults to
 * extend it. Calling bind again replaces the previous map for this container.
 * Applications that already route commands call the same operations directly.
 */
function bind(viewer: HTMLElement, bindings: Bindings = defaults): () => void {
  const commands = compile(bindings);
  function keydown(event: KeyboardEvent) {
    if (!isShortcutEvent(event)) return;
    const modifiers: string[] = [];
    if (event.ctrlKey) modifiers.push('ctrl');
    if (event.altKey) modifiers.push('alt');
    if (event.shiftKey) modifiers.push('shift');
    if (event.metaKey) modifiers.push('meta');
    // Explicit physical bindings win. Then prefer the logical key. For a
    // non-Latin layout or Option-generated symbol, keep letter shortcuts
    // reachable by their physical position without stealing a named key.
    const code = event.code ?? '';
    const action =
      (code && commands.get(shortcut(code, modifiers))) ||
      commands.get(shortcut(event.key, modifiers)) ||
      (event.key === '+' && event.shiftKey
        ? commands.get(
            shortcut(
              '+',
              modifiers.filter((m) => m !== 'shift')
            )
          )
        : undefined) ||
      (/^Key[A-Z]$/.test(code) &&
      event.key.length === 1 &&
      !/^[a-z]$/i.test(event.key)
        ? commands.get(shortcut(code.slice(3), modifiers))
        : undefined);
    if (!action) return;
    for (const node of event.composedPath()) {
      if (node instanceof HTMLDivElement && node.dataset.viewportUid) {
        const viewport = getEnabledElement(node)?.viewport;
        if (!viewport || viewport.element !== node || released(viewport))
          return;
        // A refused or held edit cannot fall through to a page command.
        if (!inputHeld() && (!event.repeat || action.repeat)) {
          const used = action.run({ viewport, event });
          if (used === false) return;
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (node === viewer) return;
    }
  }
  listeners.get(viewer)?.();
  const unbind = () => {
    viewer.removeEventListener('keydown', keydown);
    if (listeners.get(viewer) === unbind) listeners.delete(viewer);
  };
  listeners.set(viewer, unbind);
  viewer.addEventListener('keydown', keydown);
  return unbind;
}

export const hotkeys = Object.freeze({ defaults, bind });
