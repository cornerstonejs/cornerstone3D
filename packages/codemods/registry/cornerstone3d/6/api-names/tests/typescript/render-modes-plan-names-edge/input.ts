import * as cornerstone3D from '@cornerstonejs/core';

type Layer = cornerstone3D.RenderPlanLayer;

export function check(viewport: cornerstone3D.PlanarViewport, layers: Layer[]) {
  const plan = viewport.getRenderPlan();

  for (const layer of plan) {
    if ('gpu' == layer.draw || layer?.draw != "cpu") {
      continue;
    }
  }

  const { slice, draw: drawnBy } = plan[0];
  const found = plan.find((layer) => layer.slice == 'gpuVolume');

  switch (plan[0].draw) {
    case 'gpu':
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

  expect(layer.draw).toBe('cpu');
  expect(layer.draw).not.toEqual("gpu");
  expect(layer.slice).toBe('gpuVolume');
  expect(layer.reason).toBe('frame');

  return drawn === 'cpu';
}
