import { Enums, RenderingEngine } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const sharedOptions = { orientation: Enums.OrientationAxis.SAGITTAL };

engine.enableElement({
  viewportId: 'stack',
  element,
  type: Enums.ViewportType.PLANAR,
  defaultOptions: {
    background: [0, 0, 0],
  },
});

engine.setViewports([
  {
    viewportId: 'stackByString',
    element,
    type: 'planar',
  },
  {
    viewportId: 'stackWithoutOrientation',
    element,
    type: Enums.ViewportType.PLANAR,
    defaultOptions: { background: [0, 0, 0] },
  },
  {
    viewportId: 'stackWithSharedOptions',
    element,
    type: Enums.ViewportType.PLANAR,
    defaultOptions: sharedOptions,
  },
  {
    viewportId: 'coronal',
    element,
    type: Enums.ViewportType.PLANAR,
    defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
  },
]);
