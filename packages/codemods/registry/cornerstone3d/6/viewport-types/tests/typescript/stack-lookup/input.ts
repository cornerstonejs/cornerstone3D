import { RenderingEngine, Enums } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const id = 'stack';
const inputs = [{ viewportId: id, element, type: Enums.ViewportType.STACK }];
engine.setViewports(inputs);
const stacks = engine.getStackViewports();
const viewport = stacks[0];

engine.setViewports([{ viewportId: 'other', element, type: Enums.ViewportType.STACK }]);
const direct = engine.getStackViewports()[0];

// More than one viewport, or an escaped array, must stay manual.
engine.setViewports([
  { viewportId: id, element, type: Enums.ViewportType.STACK },
  { viewportId: 'other', element, type: Enums.ViewportType.STACK },
]);
const ambiguous = engine.getStackViewports()[0];

engine.setViewports([{ viewportId: id, element, type: Enums.ViewportType.STACK }]);
const shared = engine.getStackViewports();
const first = shared[0];
consume(shared);

engine.setViewports([{ viewportId: nextId(), element, type: Enums.ViewportType.STACK }]);
const dynamic = engine.getStackViewports()[0];

engine.setViewports([{ viewportId: id, element, type: Enums.ViewportType.ORTHOGRAPHIC }]);
const volume = engine.getStackViewports()[0];

consume(viewport, direct, ambiguous, first, dynamic, volume);
