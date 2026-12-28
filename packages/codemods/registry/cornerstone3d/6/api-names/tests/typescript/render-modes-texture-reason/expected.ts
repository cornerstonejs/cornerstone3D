import type { RenderPlanLayer } from '@cornerstonejs/core';
function check(layer: RenderPlanLayer, unrelated) {
  if (layer.reason === 'texture3d') return true;
  switch (layer.reason) {
    case "texture3d": return true;
    default: return unrelated.reason === 'sliceFirstOff';
  }
}
