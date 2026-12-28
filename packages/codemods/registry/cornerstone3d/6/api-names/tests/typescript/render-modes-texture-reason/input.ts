import type { RenderPlanLayer } from '@cornerstonejs/core';
function check(layer: RenderPlanLayer, unrelated) {
  if (layer.reason === 'sliceFirstOff') return true;
  switch (layer.reason) {
    case "sliceFirstOff": return true;
    default: return unrelated.reason === 'sliceFirstOff';
  }
}
