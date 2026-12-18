import type { PlanarViewport } from '@cornerstonejs/core';
import { getRenderingEngine } from '@cornerstonejs/core';
import { FramingStore } from './store';

export function zoomIn(renderingEngineId: string, store: FramingStore) {
  const viewport =
    getRenderingEngine(renderingEngineId).getViewport<PlanarViewport>('ct');
  const framing = viewport.getViewFraming();
  const { fitScale, scale, ...rest } = framing;

  viewport.setViewFraming({ zoom: 2 });
  viewport.setViewFraming({ ...rest, zoom: 2 });
  viewport.setViewFraming({ zoom: 2, ...framing });
  viewport.setViewFraming({ ...framing, scale: [2, 2], zoom: 2 });
  store.setViewFraming({ ...framing, zoom: 2 });

  return [fitScale, scale, { ...framing, zoom: 2 }];
}
