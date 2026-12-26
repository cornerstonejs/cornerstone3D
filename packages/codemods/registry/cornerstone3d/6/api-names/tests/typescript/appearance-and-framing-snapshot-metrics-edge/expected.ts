import { viewportProjection as projection } from '@cornerstonejs/core';

export function edges(viewport: unknown) {
  let snapshot = projection.get(viewport);
  const metrics = snapshot.metrics.zoom;
  const { metrics: presentation } = projection.get(viewport);
  const panOf = (presentation: { pan: number[] }) => presentation.pan;

  snapshot = projection.get(viewport);

  return [
    metrics,
    snapshot.metrics.canvasPan,
    snapshot['metrics'].canvasPan,
    presentation.canvasPan,
    panOf(snapshot.metrics),
    snapshot.metrics.canvasPan[0],
  ];
}
