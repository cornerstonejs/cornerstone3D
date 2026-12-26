import { internalComputeVolumeLabelmapFromStack } from '../SegmentationStateManager';

/**
 * Returns data and changes no segmentation: the id of a volume in the cache
 * over the given labelmap images. The volume belongs to no segmentation.
 * Each call without `options.volumeId` adds a volume to the cache; an id
 * that the cache holds already gives the volume that it holds.
 *
 * @param args.imageIds - The image ids of the labelmap.
 * @param args.options.volumeId - The id of the volume; a new id when it is
 *   not given.
 * @returns The id of the volume.
 */
export async function computeVolumeLabelmapFromStack(args) {
  return internalComputeVolumeLabelmapFromStack(args);
}
