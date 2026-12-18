import { viewportProjection } from '@cornerstonejs/core';

export function Pan({ viewport }) {
  const { metrics: presentation } = viewportProjection.get(viewport);

  return <span>{presentation.canvasPan.join(', ')}</span>;
}
