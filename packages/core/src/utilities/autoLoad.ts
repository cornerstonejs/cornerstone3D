import { getRenderingEngines } from '../RenderingEngine/getRenderingEngine';
import { readContentMode } from '../internal/viewportContentMode';
import type { IRenderingEngine } from '../types';
import getViewportsWithVolumeId from './getViewportsWithVolumeId';

type RenderingEngineAndViewportIds = {
  renderingEngine: IRenderingEngine | undefined;
  viewportIds: Array<string>;
};

/** A viewport that finds the display set of a volume: planar or 3D. */
type VolumeDrawingViewport = {
  getDisplaySetIdForVolumeId?(volumeId: string): string | undefined;
};

/**
 * Whether a viewport draws from the volume itself, as a texture or as slices
 * cut from it, so that the voxels that arrive change its picture: the display
 * set of the volume is not drawn from its images. A viewport that draws the
 * images of the same display set as they are loads each image itself, though
 * it has the volume (`hasVolumeId`, `getVolumeIds`) once the cache holds it.
 */
function drawsFromVolume(viewport: unknown, volumeId: string): boolean {
  const displaySetId = (
    viewport as VolumeDrawingViewport
  ).getDisplaySetIdForVolumeId?.(volumeId);

  return (
    displaySetId !== undefined &&
    readContentMode(viewport, displaySetId) !== 'stack'
  );
}

/**
 * Given a volumeId, it finds the viewports and renderingEngines that
 * include that volume, and triggers a render if renderingEngine is available.
 *
 * @param volumeId - The Id of the volume
 */
const autoLoad = (volumeId: string): void => {
  const renderingEngineAndViewportIds =
    getRenderingEngineAndViewportsContainingVolume(volumeId);

  if (!renderingEngineAndViewportIds?.length) {
    return;
  }

  renderingEngineAndViewportIds.forEach(({ renderingEngine, viewportIds }) => {
    if (!renderingEngine.hasBeenDestroyed) {
      renderingEngine.renderViewports(viewportIds);
    }
  });
};

/**
 * Retrieves rendering engines and their viewports that draw from the
 * specified volume (`drawsFromVolume`).
 *
 * @param volumeId - The ID of the volume to search for.
 * @returns An array of objects, each containing a rendering engine and the IDs of its viewports that draw from the volume.
 */
function getRenderingEngineAndViewportsContainingVolume(
  volumeId: string
): Array<RenderingEngineAndViewportIds> {
  const renderingEnginesArray = getRenderingEngines();
  const renderingEngineAndViewportIds: Array<RenderingEngineAndViewportIds> =
    [];

  renderingEnginesArray.forEach((renderingEngine) => {
    const viewports = getViewportsWithVolumeId(volumeId).filter((viewport) =>
      drawsFromVolume(viewport, volumeId)
    );

    if (viewports.length) {
      renderingEngineAndViewportIds.push({
        renderingEngine,
        viewportIds: viewports.map((viewport) => viewport.id),
      });
    }
  });

  return renderingEngineAndViewportIds;
}

export default autoLoad;
