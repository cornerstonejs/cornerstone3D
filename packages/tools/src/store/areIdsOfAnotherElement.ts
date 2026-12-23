import { getRenderingEngine } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

/**
 * Whether the ids of a disabled element name the viewport of another element
 * now. An application can mount a view again under the same rendering engine id
 * and viewport id before it destroys the old one. What the tools keep by those
 * ids then belongs to the new viewport and has to stay.
 */
export default function areIdsOfAnotherElement({
  element,
  renderingEngineId,
  viewportId,
}: Types.IViewportId & { element?: HTMLDivElement }): boolean {
  const owner =
    getRenderingEngine(renderingEngineId)?.getViewport(viewportId)?.element;

  return !!owner && !!element && owner !== element;
}
