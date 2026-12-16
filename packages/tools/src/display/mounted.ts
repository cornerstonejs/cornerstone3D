import { getEnabledElementByIds, type Types } from '@cornerstonejs/core';
import { released } from './lifetime';
import type { ViewportSelector } from './types';
import type { SegmentationRepresentation } from '../types/SegmentationStateTypes';

/** Renderer resources live exactly as long as their owning viewport.
 * They are the result of matching data, never a second source of truth. */
type Mount = {
  current: SegmentationRepresentation[];
  cleanup: Set<() => void>;
  pending?: Set<() => void>;
  refresh?: () => void;
  reconcile: () => void;
  dispose: () => void;
};
const mounted = new Map<Types.IViewport, Mount>();
// Intersection outlines depend on surfaces in other panes. Notify the tool
// only after those actors have actually left the scene.
const surfaceRemoved = new Set<() => void>();
export function onSurfaceRemoved(listener: () => void) {
  surfaceRemoved.add(listener);
  return () => {
    surfaceRemoved.delete(listener);
  };
}

export function notifySurfaceRemoved() {
  surfaceRemoved.forEach((listener) => listener());
}

export const mountedViews = () => mounted.keys();

export function observe(viewport: Types.IViewport, mount: Mount) {
  unobserve(viewport);
  mounted.set(viewport, mount);
}

export function unobserve(viewport: Types.IViewport) {
  const mount = mounted.get(viewport);
  mounted.delete(viewport);
  mount?.cleanup.forEach((dispose) => dispose());
  mount?.dispose();
}

export function mountOf(viewport: Types.IViewport) {
  return mounted.get(viewport);
}

/** Only retained for transitional internal APIs that take an unqualified ID. */
export function uniqueViewport(
  viewportId: string
): Types.IViewport | undefined {
  let match: Types.IViewport;
  for (const pane of mounted.keys()) {
    if (pane.id !== viewportId) continue;
    if (match) return;
    match = pane;
  }
  return match;
}
export function requireViewport(selector: ViewportSelector) {
  if (!selector || typeof selector !== 'object' || !selector.renderingEngineId)
    throw new Error('Use a viewport or its viewportId and renderingEngineId');
  const viewport = resolveViewport(selector);
  if (!viewport?.id || released(viewport))
    throw new Error('Viewport is not enabled');
  return viewport;
}

export function resolveViewport(
  selector: ViewportSelector
): Types.IViewport | undefined {
  if (!selector || typeof selector !== 'object') return;
  if ('id' in selector) return selector;
  return getEnabledElementByIds(selector.viewportId, selector.renderingEngineId)
    ?.viewport;
}
