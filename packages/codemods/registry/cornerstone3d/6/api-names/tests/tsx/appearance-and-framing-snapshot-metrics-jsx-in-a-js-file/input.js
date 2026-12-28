import { viewportProjection } from '@cornerstonejs/core';

export function Pan({ viewport }) {
  const { presentation } = viewportProjection.get(viewport);

  return <span>{presentation.pan.join(', ')}</span>;
}
