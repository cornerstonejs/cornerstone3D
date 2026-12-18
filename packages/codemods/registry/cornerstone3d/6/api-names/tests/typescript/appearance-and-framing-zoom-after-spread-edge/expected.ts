import type { Types } from '@cornerstonejs/core';

export function zoomIn(viewport: Types.IViewport, saved: Types.ViewFraming) {
  viewport.setViewFraming({ ...saved, fitScale: undefined, zoom: 2 });
  viewport.setViewFraming({
    ...saved,
    zoom: 2,
    worldPan: undefined,
    pan: [10, 5],
  });
}
