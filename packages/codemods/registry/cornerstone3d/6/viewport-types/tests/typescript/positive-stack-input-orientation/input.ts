import { Enums, RenderingEngine } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const sharedOptions = { orientation: Enums.OrientationAxis.SAGITTAL };

engine.enableElement({
  viewportId: 'stack',
  element,
  type: Enums.ViewportType.STACK,
  defaultOptions: {
    orientation: Enums.OrientationAxis.AXIAL,
    background: [0, 0, 0],
  },
});

engine.setViewports([
  {
    viewportId: 'stackByString',
    element,
    type: 'stack',
    defaultOptions: { orientation: Enums.OrientationAxis.SAGITTAL },
  },
  {
    viewportId: 'stackWithoutOrientation',
    element,
    type: Enums.ViewportType.STACK,
    defaultOptions: { background: [0, 0, 0] },
  },
  {
    viewportId: 'stackWithSharedOptions',
    element,
    type: Enums.ViewportType.STACK,
    defaultOptions: sharedOptions,
  },
  {
    viewportId: 'coronal',
    element,
    type: Enums.ViewportType.ORTHOGRAPHIC,
    defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
  },
]);
