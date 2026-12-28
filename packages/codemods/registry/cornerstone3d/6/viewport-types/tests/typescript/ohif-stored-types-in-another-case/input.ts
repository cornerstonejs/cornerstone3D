import { Enums, RenderingEngine } from '@cornerstonejs/core';

const { ViewportType } = Enums;

export function getViewportType(viewportType: string) {
  switch (viewportType.toLowerCase()) {
    case 'planarnext':
      return ViewportType.PLANAR_NEXT;
    case 'volume3dnext':
      return ViewportType.VOLUME_3D_NEXT;
    case 'stack':
      return stackType();
    default:
      return volumeType();
  }
}

const stackType = () => ViewportType.STACK;
const volumeType = () => ViewportType.ORTHOGRAPHIC;

export const byShape = {
  stack: ViewportType.STACK,
  volume: ViewportType.ORTHOGRAPHIC,
};

export const layout = { type: ViewportType.STACK, columns: 2 };

export const wide = 'VIDEONEXT';
export const other = 'planarnextdoor';

export function enable(engine: RenderingEngine, common: { element: Element }) {
  engine.setViewports([{ ...common, type: ViewportType.STACK }]);
}
