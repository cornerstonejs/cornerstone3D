import type { Types } from '@cornerstonejs/core';

/** IDs may contain any separator and the same viewport ID may be in two engines. */
export function viewportKey({
  renderingEngineId,
  viewportId,
}: Types.IViewportId): string {
  return JSON.stringify([renderingEngineId, viewportId]);
}
