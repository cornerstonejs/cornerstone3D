import type { Types } from '@cornerstonejs/core';

type Viewport = Types.IViewport;

/** The place that Undo or Redo showed last in a pane. */
const places = new WeakMap<Viewport, Types.ViewReference>();

/** Undo and Redo show where a step happened. */
export function showReplayed(viewport: Viewport, place: Types.ViewReference) {
  // First, because linked panes can follow before the call returns.
  places.set(viewport, place);
  viewport.setViewReference(place);
}

/** A linked pane went to that place as well. */
export function followReplay(source: Viewport, target: Viewport) {
  if (showsReplay(source)) places.set(target, target.getViewReference());
}

/** Whether the pane still shows that place. Nobody asked for a calculation
 * there: what the step had calculated came back with it. */
export function showsReplay(viewport: Viewport): boolean {
  const place = places.get(viewport);
  if (place && !viewport.isReferenceViewable(place)) places.delete(viewport);
  return places.has(viewport);
}

/** Somebody works in the pane again. */
export function endReplay(viewport: Viewport) {
  places.delete(viewport);
}
