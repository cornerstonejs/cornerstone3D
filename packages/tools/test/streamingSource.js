import {
  cache,
  Enums,
  StreamingImageVolume,
  utilities,
} from '@cornerstonejs/core';

const { VoxelManager } = utilities;
const { FULL_RESOLUTION, SUBRESOLUTION } = Enums.ImageQualityStatus;

/**
 * Puts an image into the cache, as a loader does. A stream can bring one of
 * fewer pixels first. `scalarData` has `components` values for each pixel.
 */
export function arrive(
  imageId,
  scalarData,
  { width = 2, height = 2, components = 1, reduced = false } = {}
) {
  cache.putImageSync(imageId, {
    imageId,
    width,
    height,
    rows: height,
    columns: width,
    numberOfComponents: components,
    imageQualityStatus: reduced ? SUBRESOLUTION : FULL_RESOLUTION,
    sizeInBytes: scalarData.byteLength,
    voxelManager: VoxelManager.createImageVoxelManager({
      width,
      height,
      numberOfComponents: components,
      scalarData,
    }),
  });
}

/** A volume of 1 mm voxels over images that a loader still has to bring. */
export function streamingVolume(volumeId, { origin = [0, 0, 0], ...grid }) {
  const { imageIds } = grid;
  const kind = { dataType: 'Int16Array', numberOfComponents: 1 };
  return new StreamingImageVolume(
    {
      ...grid,
      ...kind,
      volumeId,
      metadata: { Modality: 'CT', FrameOfReferenceUID: 'roi' },
      spacing: [1, 1, 1],
      origin,
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      voxelManager: VoxelManager.createImageVolumeVoxelManager({
        ...grid,
        ...kind,
      }),
    },
    { imageIds, loadStatus: { loaded: false, callbacks: [] } }
  );
}
