import { viewportProjection as projection } from '@cornerstonejs/core';

export function edges(viewport: unknown) {
  let snapshot = projection.get(viewport);
  const metrics = snapshot.presentation.zoom;
  const { presentation } = projection.get(viewport);
  const panOf = (presentation: { pan: number[] }) => presentation.pan;

  snapshot = projection.get(viewport);

  return [
    metrics,
    snapshot.presentation.pan,
    snapshot['presentation'].rawPan,
    presentation.pan,
    panOf(snapshot.presentation),
    snapshot.presentation.pan[0],
  ];
}
