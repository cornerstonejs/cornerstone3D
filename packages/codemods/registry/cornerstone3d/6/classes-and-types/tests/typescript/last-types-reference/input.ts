import { RenderingEngine, type Types } from '@cornerstonejs/core';
import type { Types as CS } from '@cornerstonejs/core';

const engine = new RenderingEngine('engine');
export const pane = engine.getViewport('axial') as Types.IVolumeViewport;
export type Stack = CS.IStackViewport;
