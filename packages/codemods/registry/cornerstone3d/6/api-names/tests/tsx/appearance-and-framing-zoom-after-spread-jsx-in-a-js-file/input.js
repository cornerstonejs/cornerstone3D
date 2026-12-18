import { getRenderingEngine } from '@cornerstonejs/core';

export function ZoomButton({ renderingEngineId, viewportId }) {
  const viewport = getRenderingEngine(renderingEngineId).getViewport(viewportId);
  const zoomIn = () => {
    const framing = viewport.getViewFraming();

    viewport.setViewFraming({ ...framing, zoom: framing.zoom * 2 });
  };

  return <button onClick={zoomIn}>Zoom</button>;
}
