import { cache, imageLoader, type Types } from '@cornerstonejs/core';
import {
  createSliceReader,
  hasSlice,
  type SliceReader,
  type VolumeVoxels,
} from '@cornerstonejs/core/utilities/volumeSliceReader';

type Pixels = Types.PixelDataTypedArray;
/** Slices of a volume by their number, in the order of the volume. */
export type VolumeSlices = Map<number, Pixels>;

/** The image from the cache, or from its loader. */
export const loadImage = async (imageId: string): Promise<Types.IImage> =>
  cache.getImage(imageId) ?? imageLoader.loadAndCacheImage(imageId);

/**
 * The image of each slice of a volume. A phase of a 4D series can miss some.
 * @param group - the phase, by default the one that the volume shows
 */
export function getSliceImageIds(
  volume: Types.IImageVolume | undefined,
  group = (volume as Types.IDynamicImageVolume)?.dimensionGroupNumber
): (string | undefined)[] {
  return (
    (volume as Types.IDynamicImageVolume)?.getDimensionGroupSliceImageIds?.(
      group
    ) ??
    volume?.imageIds ??
    []
  );
}

/** Whether any image of a volume is in the cache. */
export const hasImages = (voxelManager: VolumeVoxels) =>
  Array.from({ length: voxelManager.dimensions[2] }).some((_, k) =>
    hasSlice(voxelManager, k)
  );

const notInCache = (imageId: string) =>
  new Error(`The image ${imageId} under the segmentation is not in the cache`);

/**
 * Copies of some slices of a volume.
 * @throws when an image has left the cache since `loadSlices`
 */
export function copySlices(
  voxelManager: VolumeVoxels,
  imageIds: (string | undefined)[],
  slices: number[]
): VolumeSlices {
  const readSlice = createSliceReader(voxelManager);
  return new Map(
    slices.map((k) => {
      const pixels = readSlice(k);
      if (!pixels) throw notInCache(imageIds[k]);
      return [k, pixels.slice()];
    })
  );
}

/** Whether a slice of a mask has voxels of some segments. The background (0)
 * counts as being on every slice. */
export function hasSegments(mask: Pixels, segments: number[]): boolean {
  if (segments.includes(0)) return true;
  // The search for a single value is built in, and much faster than a loop.
  if (segments.length === 1) return mask.includes(segments[0]);
  const selected = new Set(segments);
  for (let i = 0; i < mask.length; i++)
    if (mask[i] && selected.has(mask[i])) return true;
  return false;
}

/**
 * Copies of the slices on which a mask has voxels of some segments. A lesion
 * lies on a few slices of a series, and nobody needs the others to measure it.
 *
 * @returns undefined when no slice of the mask has an image
 */
export function copyMaskedSlices(
  readSlice: SliceReader,
  count: number,
  segments: number[]
): VolumeSlices | undefined {
  const masked: VolumeSlices = new Map();
  let hasMask = false;
  for (let k = 0; k < count; k++) {
    const mask = readSlice(k);
    if (!mask) continue;
    hasMask = true;
    if (hasSegments(mask, segments)) masked.set(k, mask.slice());
  }
  return hasMask ? masked : undefined;
}

/**
 * Loads slices of a volume. A volume reads nothing for an image that has not
 * arrived, and gives 0 for it with all its voxels. A 0 is a value, so it must
 * not get into the statistics.
 *
 * @returns the slices that the volume has. A phase of a 4D series can miss one,
 * and another phase never stands in for it.
 * @throws when an image does not load
 */
export async function loadSlices(
  voxelManager: VolumeVoxels,
  imageIds: (string | undefined)[],
  slices: number[]
): Promise<number[]> {
  const found = await Promise.all(
    slices.map(async (k) => {
      if (hasSlice(voxelManager, k)) return true;
      if (!imageIds[k]) return false;
      await loadImage(imageIds[k]);
      if (!hasSlice(voxelManager, k)) throw notInCache(imageIds[k]);
      return true;
    })
  );
  return slices.filter((_, i) => found[i]);
}
