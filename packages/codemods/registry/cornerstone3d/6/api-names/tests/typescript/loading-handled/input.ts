import { cache, utilities, volumeLoader } from '@cornerstonejs/core';
import { createNiftiImageIdsAndCacheMetadata } from '@cornerstonejs/nifti-volume-loader';

// The file splits the volumes, and lets go of the slices it owns.
export async function open(url: string, volumeId: string) {
  const imageIds = await createNiftiImageIdsAndCacheMetadata({ url });
  const { imageIdGroups } = utilities.splitImageIdsBy4DTags(imageIds);
  const local = volumeLoader.createLocalVolume(volumeId, { preventCache: true });
  cache.releaseImages(local.imageIds);
  return imageIdGroups;
}
