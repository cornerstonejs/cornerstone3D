import type {
  PlanarViewport,
  RenderPlanLayer,
  RenderPlanSlice,
} from '@cornerstonejs/core';
import { Enums, RenderingEngine, eventTarget } from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('engine');
const viewport = renderingEngine.getViewport<PlanarViewport>('CT');

export function describeLayer(layer: RenderPlanLayer): string {
  if (layer.slice === 'gpuVolume') {
    return '3D texture';
  }

  return layer.draw === 'cpu' ? 'canvas' : 'webgl';
}

export function check(kind: RenderPlanSlice) {
  const source = viewport.getRenderPlan()[0];
  const onGpu = viewport.getRenderPlan().every((layer) => layer.draw === 'gpu');
  const cutOnGpu = source.slice !== "gpuVolume";
  const plain = source.reason === 'slice';
  const sampled = source.slice === 'cpu';

  return [kind, onGpu, cutOnGpu, plain, sampled];
}

eventTarget.addEventListener(Enums.Events.RENDER_PLAN_CHANGED, (evt) => {
  if (evt.detail.current.draw !== 'gpu') {
    console.log(evt.detail.previous?.slice);
  }
});
