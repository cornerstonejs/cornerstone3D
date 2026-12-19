import { viewportProjection } from '@cornerstonejs/core';

type LutPresentation = {
  presentation: { pan: number[]; rawPan: number[] };
};

export function untouched(state: LutPresentation, viewport: unknown) {
  const pan = state.presentation.pan;
  const { presentation } = state;
  const framing = viewportProjection.getFraming(viewport);
  const metrics = viewportProjection.get(viewport)?.metrics.canvasPan;

  return [pan, presentation.rawPan, framing?.pan, metrics];
}
