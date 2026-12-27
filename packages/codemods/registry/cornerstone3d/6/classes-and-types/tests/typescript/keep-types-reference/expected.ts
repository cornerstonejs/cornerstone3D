import { RenderingEngine, type Types } from '@cornerstonejs/core';
import type { Types as CS, PlanarViewport } from '@cornerstonejs/core';

declare function getId(point: Types.Point2): string;
const engine = new RenderingEngine('engine');
export const pane = engine.getViewport<PlanarViewport>(getId([0, 1] as Types.Point2));
export type Stack = PlanarViewport;
export type { CS };
