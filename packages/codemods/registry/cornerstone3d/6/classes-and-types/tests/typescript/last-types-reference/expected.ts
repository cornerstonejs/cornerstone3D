import { RenderingEngine } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
export const pane = engine.getViewport<PlanarViewport>('axial');
export type Stack = PlanarViewport;
