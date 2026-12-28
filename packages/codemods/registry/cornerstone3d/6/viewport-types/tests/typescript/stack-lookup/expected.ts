import { RenderingEngine, Enums } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const id = 'stack';
const inputs = [{ viewportId: id, element, type: Enums.ViewportType.PLANAR }];
engine.setViewports(inputs);
const viewport = engine.getViewport(id);

engine.setViewports([{ viewportId: 'other', element, type: Enums.ViewportType.PLANAR }]);
const direct = engine.getViewport('other');

// More than one viewport, or an escaped array, must stay manual.
engine.setViewports([
  { viewportId: id, element, type: Enums.ViewportType.PLANAR },
  { viewportId: 'other', element, type: Enums.ViewportType.PLANAR },
]);
const ambiguous = engine.getStackViewports()[0];

engine.setViewports([{ viewportId: id, element, type: Enums.ViewportType.PLANAR }]);
const shared = engine.getStackViewports();
const first = shared[0];
consume(shared);

engine.setViewports([{ viewportId: nextId(), element, type: Enums.ViewportType.PLANAR }]);
const dynamic = engine.getStackViewports()[0];

engine.setViewports([{ viewportId: id, element, type: Enums.ViewportType.PLANAR, defaultOptions: { orientation: Enums.OrientationAxis.AXIAL } }]);
const volume = engine.getStackViewports()[0];

consume(viewport, direct, ambiguous, first, dynamic, volume);
