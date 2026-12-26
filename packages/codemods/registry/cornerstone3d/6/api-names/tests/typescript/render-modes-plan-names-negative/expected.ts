import type { PlanarViewport } from '@cornerstonejs/core';
import { RenderingEngine } from '@cornerstonejs/core';

const renderingEngine = new RenderingEngine('engine');
const viewport = renderingEngine.getViewport<PlanarViewport>('CT');
const shapes = [{ draw: 'gpu', slice: 'cpu', reason: 'slice' }];

export function check(canvas: { draw: () => void; slice: string }) {
  const plan = viewport.getRenderPlan();
  const first = plan.slice(0, 1);
  const layer = plan[0];

  canvas.draw();

  return [
    first,
    layer.reslice === 'texture3d',
    layer.draw === 'webgl',
    layer.draw !== 'canvas',
    layer.reason === 'slab',
    layer.reason === undefined,
    layer.slab > 0,
    shapes[0].draw === 'gpu',
    shapes[0].slice === 'cpu',
    canvas.slice === 'frame',
  ];
}
