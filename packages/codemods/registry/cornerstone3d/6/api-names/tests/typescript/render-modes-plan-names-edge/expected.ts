import * as cornerstone3D from '@cornerstonejs/core';

type Layer = cornerstone3D.RenderPlanLayer;

export function check(viewport: cornerstone3D.PlanarViewport, layers: Layer[]) {
  const plan = viewport.getRenderPlan();

  for (const layer of plan) {
    if ('webgl' == layer.draw || layer?.draw != "canvas") {
      continue;
    }
  }

  const { slice, draw: drawnBy } = plan[0];
  const found = plan.find((layer) => layer.reslice == 'texture3d');

  switch (plan[0].draw) {
    case 'webgl':
      return [slice, drawnBy, found];
  }

  return [
    layers[0].draw === 'cpu',
    plan[0].reason !== 'frame',
    plan[0].slice === 'frame',
  ];
}

export function expectations(viewport: cornerstone3D.PlanarViewport) {
  const layer = viewport.getRenderPlan()[0];
  const drawn = layer.draw;

  expect(layer.draw).toBe('canvas');
  expect(layer.draw).not.toEqual("webgl");
  expect(layer.reslice).toBe('texture3d');
  expect(layer.reason).toBe('frame');

  return drawn === 'cpu';
}
