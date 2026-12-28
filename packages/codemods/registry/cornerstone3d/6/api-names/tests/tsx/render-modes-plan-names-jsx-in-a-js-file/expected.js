import { getEnabledElement } from '@cornerstonejs/core';

export function PlanBadge({ element }) {
  const { viewport } = getEnabledElement(element);
  const layer = viewport.getRenderPlan()[0];

  return (
    <span title={layer.slice}>
      {layer.draw === 'canvas' ? 'CPU' : 'GPU'}
      {layer.reslice === 'texture3d' ? ' 3D' : ''}
    </span>
  );
}
