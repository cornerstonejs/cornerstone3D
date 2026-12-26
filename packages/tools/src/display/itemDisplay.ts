import type { Types } from '@cornerstonejs/core';
import { isCurrent, type Entry } from '../stateManagement/records';
import { segmentColor } from './colors';
import { released } from './lifetime';
import { requireViewport } from './mounted';
import {
  eye,
  getStyle,
  resetItemStyle,
  setHighlight,
  setRepresentation,
  setStyle,
  setVisible,
  type StyleFields,
} from './settings';
import type {
  DisplayRepresentation,
  SegmentationTarget,
  ViewportSelector,
} from './types';

/** Keep the lifetime, never just the key. The planner rechecks identity on commit. */
function actions(entry: Entry, viewport?: Types.IViewport) {
  const { target } = entry;
  const { segmentationId, segmentIndex } = target;
  function current() {
    if (!isCurrent(entry) || (viewport && released(viewport))) {
      throw new Error('Display object or viewport is no longer available');
    }
    return viewport;
  }
  return {
    get visible() {
      return eye(current(), entry);
    },
    setVisible(visible: boolean) {
      if (typeof visible !== 'boolean')
        throw new TypeError('Expected a boolean');
      return setVisible(viewport, target, visible, entry);
    },
    resetVisibility: () => setVisible(viewport, target, null, entry),
    setStyle(style: StyleFields, kind?: DisplayRepresentation) {
      if (!style) throw new TypeError('Expected a display style');
      return setStyle(viewport, target, style, kind, entry);
    },
    getStyle: (kind?: DisplayRepresentation) =>
      getStyle(current(), target, kind),
    resetStyle: (field?: string, kind?: DisplayRepresentation) =>
      resetItemStyle(viewport, entry, field, kind),
    ...(segmentIndex
      ? {
          getColor: () => segmentColor(current(), segmentationId, segmentIndex),
        }
      : segmentationId
        ? {
            setRepresentation(kind: DisplayRepresentation) {
              if (!kind) throw new TypeError('Expected a representation');
              return setRepresentation(
                viewport,
                target as SegmentationTarget,
                kind,
                entry
              );
            },
            resetRepresentation: () =>
              setRepresentation(
                viewport,
                target as SegmentationTarget,
                null,
                entry
              ),
          }
        : {}),
    ...(viewport
      ? {
          setHighlight: (style: StyleFields | null) =>
            setHighlight(current(), target, style),
        }
      : {
          forViewport: (selector: ViewportSelector) =>
            Object.freeze(actions(entry, requireViewport(selector))),
        }),
  };
}

export function itemDisplay(entry: Entry) {
  return Object.freeze(actions(entry));
}
