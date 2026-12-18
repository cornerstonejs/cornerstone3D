import { getRenderingEngines } from '../RenderingEngine/getRenderingEngine';
import {
  viewportSupportsVolumeId,
  type VolumeIdViewport,
} from './viewportCapabilities';

/**
 * The viewports that have a display set mounted whose volume is this volume
 * id (`hasVolumeId`): a planar viewport whether it cuts its slices from the
 * volume or draws its images as they are, and a 3D viewport. A viewport of
 * other data of the same frame of reference, or of the same images under
 * another volume id, is not one of them, nor is one whose images would only
 * get the volume: the cache must hold it. Nothing is made or loaded to
 * answer. A caller that needs the voxels of the volume on the GPU or the
 * image data of the volume checks what the viewport draws from, with
 * `getVolumeIds()`.
 *
 * @param volumeId - The ID of the volume to search for within viewports.
 * @returns The viewports that have the volume mounted.
 */
function getViewportsWithVolumeId(volumeId: string): VolumeIdViewport[] {
  // If rendering engine is not provided, use all rendering engines
  const renderingEngines = getRenderingEngines();

  const targetViewports: VolumeIdViewport[] = [];

  renderingEngines.forEach((renderingEngine) => {
    const viewports = renderingEngine
      .getViewports()
      .filter(viewportSupportsVolumeId);
    const filteredViewports = viewports.filter((vp) =>
      vp.hasVolumeId(volumeId)
    );
    targetViewports.push(...filteredViewports);
  });

  return targetViewports;
}

export default getViewportsWithVolumeId;
