import type { PlanarViewport } from '@cornerstonejs/core';
import { getRenderingEngine, viewportProjection } from '@cornerstonejs/core';

export function zoomIn(renderingEngineId: string, viewportId: string) {
  const viewport =
    getRenderingEngine(renderingEngineId).getViewport<PlanarViewport>(
      viewportId
    );
  const framing = viewport.getViewFraming();

  viewport.setViewFraming({ ...framing, zoom: framing.zoom * 2 });

  return viewportProjection.withFraming(viewport, { ...framing, zoom: 3 });
}
