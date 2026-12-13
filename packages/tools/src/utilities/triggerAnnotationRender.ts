import { resolveViewport } from '../display/mounted';
import { annotationRenderingEngine } from '../stateManagement/annotation/AnnotationRenderingEngine';
import { released } from '../display/interactions';
import type { ViewportSelector } from '../display/types';

/** Request an SVG redraw. Keep the engine with each viewport when two
 * engines use the same ID. A disabled viewport no longer has a surface. */
export function triggerAnnotationRender(
  target: HTMLDivElement | ViewportSelector | readonly ViewportSelector[]
): void {
  if (
    typeof HTMLDivElement !== 'undefined' &&
    target instanceof HTMLDivElement
  ) {
    annotationRenderingEngine.renderViewport(target);
    return;
  }
  const viewports: readonly ViewportSelector[] = Array.isArray(target)
    ? target
    : [target as ViewportSelector];
  for (const item of viewports) {
    if (typeof item === 'string')
      throw new Error(
        'Pass a viewport or both viewportId and renderingEngineId'
      );
    const viewport = resolveViewport(item);
    if (viewport?.element && !released(viewport))
      annotationRenderingEngine.renderViewport(viewport.element);
  }
}

export default triggerAnnotationRender;
