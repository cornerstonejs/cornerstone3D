import type {
  PlanarViewport,
  RenderPlanLayer,
  RenderPlanSlice,
} from '@cornerstonejs/core';
import { Enums, RenderingEngine, eventTarget } from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('engine');
const viewport = renderingEngine.getViewport<PlanarViewport>('CT');

export function describeLayer(layer: RenderPlanLayer): string {
  if (layer.reslice === 'texture3d') {
    return '3D texture';
  }

  return layer.draw === 'canvas' ? 'canvas' : 'webgl';
}

export function check(kind: RenderPlanSlice) {
  const source = viewport.getRenderPlan()[0];
  const onGpu = viewport.getRenderPlan().every((layer) => layer.draw === 'webgl');
  const cutOnGpu = source.reslice !== "texture3d";
  const plain = source.reason === 'slice';
  const sampled = source.slice === 'cpu';

  return [kind, onGpu, cutOnGpu, plain, sampled];
}

eventTarget.addEventListener(Enums.Events.RENDER_PLAN_CHANGED, (evt) => {
  if (evt.detail.current.draw !== 'webgl') {
    console.log(evt.detail.previous?.slice);
  }
});
