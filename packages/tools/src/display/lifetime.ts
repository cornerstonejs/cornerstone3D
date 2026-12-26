import type { Types } from '@cornerstonejs/core';

const disposed = new WeakSet<Types.IViewport>();

/** An engine can replace a pane while retaining its id and element. */
export function released(viewport: Types.IViewport) {
  return !viewport || disposed.has(viewport) || !!viewport.isDestroyed;
}

export function release(viewport: Types.IViewport) {
  disposed.add(viewport);
}
