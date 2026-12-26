import {
  cache,
  volumeLoader,
  utilities as csUtils,
  type Types,
} from '@cornerstonejs/core';

export function volumeForImages(imageIds: string[]): Types.IImageVolume {
  const volumeId = csUtils.getDefaultVolumeId(imageIds);
  return (
    cache.getVolume(volumeId) ??
    volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, imageIds)
  );
}

/** Tool-initiated reconstruction must not turn a displaced frame into a
 * regular grid. Applications can still supply a volume explicitly. */
export function getOrCreateRegularImageVolume(
  imageIds: string[]
): Types.IImageVolume | undefined {
  if (imageIds?.length && csUtils.isRegularVolumeGrid(imageIds)) {
    return volumeForImages(imageIds);
  }
}
