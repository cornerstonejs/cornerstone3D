import { RenderingEngine } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
const other = { getStackViewports: () => [] };

const first = engine.getStackViewports()[0];
const volumes = engine['getVolumeViewports']();
console.log(first, volumes, other.getStackViewports());
