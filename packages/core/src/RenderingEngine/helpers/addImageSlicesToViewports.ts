import type { IStackInput, IRenderingEngine } from '../../types';
import type PlanarViewport from '../Viewports/Planar/PlanarViewport';
import type VideoViewport from '../Viewports/Video/VideoViewport';

/**
 * Add image overlays to the requested viewports. Validate every destination
 * before the first mount and propagate asynchronous failures to the caller.
 */
export default async function addImageSlicesToViewports(
  renderingEngine: IRenderingEngine,
  stackInputs: IStackInput[],
  viewportIds: string[]
): Promise<void> {
  const destinations = viewportIds.map((id) => {
    const viewport = renderingEngine.getViewport<
      PlanarViewport | VideoViewport
    >(id);
    if (!viewport) throw new Error(`Viewport with Id ${id} does not exist`);
    if (typeof viewport.addImages !== 'function') {
      throw new Error(`Viewport ${id} does not support image overlays`);
    }
    return viewport;
  });
  await Promise.all(
    destinations.map((viewport) => viewport.addImages(stackInputs))
  );
}
