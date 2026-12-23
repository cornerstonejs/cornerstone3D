import { getEnabledElement, utilities, type Types } from '@cornerstonejs/core';
import type { Annotation, EventTypes } from '../../types';
import { annotationEntry } from '../records';
import { check } from '../../display/evaluation';
import { trackInteraction } from '../../display/interactions';
import { Events } from '../../enums';
import { state } from '../../store/state';
import {
  findContourBoundary,
  validRegion,
} from '../../utilities/contours/region';
import { getViewportsWithToolToRender } from '../../utilities/viewportFilters';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import {
  MOUSE_PROXIMITY,
  TOUCH_PROXIMITY,
} from '../../utilities/touch/constants';
import { pendingAnnotationEdit } from './annotationEdit';
import { triggerAnnotationModified } from './helpers/state';
import { afterRelease, inputHeld } from '../../eventListeners/pointerState';

/** Move an inner boundary and its controls together. The annotation remains
 * the only selected object, access check, history identity and render target. */
export function startHoleGesture(
  event: EventTypes.InteractionEventType,
  record: Annotation,
  touch = false
): boolean {
  const shape = record.data?.contour;
  if (!shape?.holes?.length) return false;
  const { element, currentPoints } = event.detail;
  const viewport = getEnabledElement(element)?.viewport;
  const entry = annotationEntry(record.annotationUID);
  if (!viewport || entry?.data() !== record) return false;
  const hit = findContourBoundary(
    record,
    viewport,
    currentPoints.canvas,
    touch ? TOUCH_PROXIMITY : MOUSE_PROXIMITY
  );
  if (!hit?.holeId) return false;
  if (!check(viewport, 'edit', entry.target).allowed) return true;
  event.preventDefault();
  const original = shape.holes;
  const hole = original.find((h) => h.holeId === hit.holeId);
  const origin = currentPoints.world;
  const views = getViewportsWithToolToRender(element, record.metadata.toolName);
  const move = touch ? Events.TOUCH_DRAG : Events.MOUSE_DRAG;
  const up = touch ? Events.TOUCH_END : Events.MOUSE_UP;
  let stopped = false;
  let dispose: () => void;
  let unwatch: () => void;
  function cleanup() {
    if (stopped) return;
    stopped = true;
    state.isInteractingWithTool = false;
    element.removeEventListener(move, drag);
    element.removeEventListener(up, finish);
    if (!touch) element.removeEventListener(Events.MOUSE_CLICK, finish);
    unwatch?.();
    dispose?.();
  }
  const memo = pendingAnnotationEdit(entry, viewport, false, cleanup);
  function cancel() {
    if (stopped) return;
    shape.holes = original;
    cleanup();
    memo.commitMemo();
    record.invalidated = true;
    triggerAnnotationRender(views);
  }
  function drag(e: Event) {
    if (stopped) return;
    const world = (e as EventTypes.InteractionEventType).detail.currentPoints
      .world;
    const shift = ([x, y, z]: Types.Point3): Types.Point3 => [
      x + world[0] - origin[0],
      y + world[1] - origin[1],
      z + world[2] - origin[2],
    ];
    const moved = { ...hole, polyline: hole.polyline.map(shift) };
    if (hole.handles?.points)
      moved.handles = {
        ...hole.handles,
        points: hole.handles.points.map(shift),
      };
    shape.holes = original.map((item) => (item === hole ? moved : item));
    record.invalidated = true;
    triggerAnnotationRender(views);
  }
  function finish() {
    if (stopped) return;
    if (!check(viewport, 'edit', entry.target).allowed || !validRegion(record))
      return cancel();
    cleanup();
    // Interpolation follows the hole, so the event is part of the gesture.
    if (shape.holes !== original) triggerAnnotationModified(record, element);
    if (memo.commitMemo()) utilities.HistoryMemo.DefaultHistoryMemo.push(memo);
    triggerAnnotationRender(views);
  }
  state.isInteractingWithTool = true;
  element.addEventListener(move, drag);
  element.addEventListener(up, finish);
  if (!touch) element.addEventListener(Events.MOUSE_CLICK, finish);
  if (inputHeld()) unwatch = afterRelease(cancel);
  dispose = trackInteraction({ entry, viewport, gesture: true, cancel });
  if (stopped) dispose();
  return true;
}
