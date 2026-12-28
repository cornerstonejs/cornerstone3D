import type { ViewportDataBinding } from '../ViewportArchitectureTypes';
import type {
  PlanarDisplaySetAppearance,
  PlanarViewportRenderContext,
} from './PlanarViewportTypes';

/**
 * @internal The order of the view props of a renderer after a remount, in which
 * the props that the new attachment added (`mountedProps` that are in
 * `propsAfter` but not in `propsBefore`) take the place of the first prop that
 * the remount removed (in `propsBefore`, not in `propsAfter`). Every other prop
 * keeps its order, and a prop that something else added during the remount
 * stays at the end. Returns undefined when the order does not change: nothing
 * was removed (the old attachment drew no vtk actor, or the remount failed or
 * went stale), or nothing was added.
 */
export function getRemountedViewPropOrder<T>(
  propsBefore: readonly T[],
  propsAfter: readonly T[],
  mountedProps: readonly T[]
): T[] | undefined {
  const before = new Set(propsBefore);
  const after = new Set(propsAfter);
  const added = mountedProps.filter(
    (prop) => after.has(prop) && !before.has(prop)
  );
  const addedSet = new Set(added);

  if (!added.length || propsBefore.every((prop) => after.has(prop))) {
    return;
  }

  const order: T[] = [];
  let placed = false;

  for (const prop of propsBefore) {
    if (after.has(prop)) {
      order.push(prop);
    } else if (!placed) {
      order.push(...added);
      placed = true;
    }
  }

  order.push(
    ...propsAfter.filter((prop) => !before.has(prop) && !addedSet.has(prop))
  );

  return order.every((prop, index) => prop === propsAfter[index])
    ? undefined
    : order;
}

/**
 * Puts the view props of a renderer in the given order. The props from the
 * first one out of place on are removed and added again, which keeps their
 * scene graph nodes. vtk.js 36.4.1 does not move an existing scene graph node
 * when the props change order (the `enforceOrder` move of
 * `vtkViewNode.addMissingNodes` passes the wrong arguments), and draws in the
 * order of the nodes. So the nodes of the props that were added again are
 * removed as well, and the next build pass makes them again, after the new
 * props, in the order of the props. A volume texture lives outside the node and
 * is not uploaded again.
 */
function applyViewPropOrder(
  renderer: PlanarViewportRenderContext['vtk']['renderer'],
  order: unknown[]
): void {
  const props = renderer.getViewProps() as unknown[];
  const first = order.findIndex((prop, index) => props[index] !== prop);

  if (first < 0) {
    return;
  }

  const moved = order.slice(first) as ReturnType<typeof renderer.getViewProps>;
  const rendererNode = renderer
    .getVTKWindow?.()
    ?.getViews?.()?.[0]
    ?.getViewNodeFor?.(renderer);

  moved.forEach((prop) => renderer.removeViewProp(prop));
  moved.forEach((prop) => {
    renderer.addViewProp(prop);

    const node = rendererNode?.getViewNodeFor(prop);

    if (node) {
      rendererNode.removeNode(node);
    }
  });
}

/** The vtk actors of the actor entries of a binding. */
function getBindingActors(
  binding: ViewportDataBinding<PlanarDisplaySetAppearance> | undefined
): unknown[] {
  if (!binding) {
    return [];
  }

  const entries =
    binding.getActorEntries?.(binding.data) ??
    [binding.getActorEntry?.(binding.data)].filter(Boolean);

  return entries.map((entry) => entry.actor);
}

/** The view props of the vtk renderer of a planar viewport, as a copy. */
export function getViewProps(
  renderer: PlanarViewportRenderContext['vtk']['renderer']
): unknown[] {
  return typeof renderer?.getViewProps === 'function'
    ? [...renderer.getViewProps()]
    : [];
}

/**
 * Puts the vtk actors of a remounted binding in the place that the actors of
 * the binding it replaced had in the renderer (`getRemountedViewPropOrder`).
 * Without this the new actors are drawn last, and an overlay drawn before them
 * hides them where it writes depth.
 */
export function keepViewPropPlace(
  renderer: PlanarViewportRenderContext['vtk']['renderer'],
  propsBefore: unknown[],
  binding: ViewportDataBinding<PlanarDisplaySetAppearance> | undefined
): void {
  const order = getRemountedViewPropOrder(
    propsBefore,
    getViewProps(renderer),
    getBindingActors(binding)
  );

  if (order) {
    applyViewPropOrder(renderer, order);
  }
}
