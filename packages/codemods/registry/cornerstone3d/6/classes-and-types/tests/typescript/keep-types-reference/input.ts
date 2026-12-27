import { RenderingEngine, type Types } from '@cornerstonejs/core';
import type { Types as CS } from '@cornerstonejs/core';

declare function getId(point: Types.Point2): string;
const engine = new RenderingEngine('engine');
export const pane = engine.getViewport(getId([0, 1] as Types.Point2)) as Types.IVolumeViewport;
export type Stack = CS.IStackViewport;
export type { CS };
