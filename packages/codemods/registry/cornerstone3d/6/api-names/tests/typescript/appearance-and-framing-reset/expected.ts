import type { Types } from '@cornerstonejs/core';
export function defaults(viewport: Types.IViewport, displaySetId: string) {
  viewport.resetViewState();
  viewport.resetDisplaySetAppearance(displaySetId);
  viewport.reset();
}
