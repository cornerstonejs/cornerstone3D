import { cache, imageLoader, type Types } from '@cornerstonejs/core';

type Pixels = ArrayLike<number>;
type VoxelManager = {
  dimensions: Types.Point3;
  getAtIndex(index: number): unknown;
};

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

/** The slices of a volume on which a mask has voxels of some segments. */
export function getMaskedSlices(
  mask: Pixels,
  [columns, rows, count]: Types.Point3,
  segments: number[]
): number[] {
  const selected = new Set(segments);
  const size = columns * rows;
  return Array.from({ length: count }, (_, k) => k).filter((k) => {
    for (let i = k * size; i < (k + 1) * size; i++)
      if (mask[i] && selected.has(mask[i])) return true;
    return false;
  });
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
  voxelManager: VoxelManager,
  imageIds: (string | undefined)[],
  slices: number[]
): Promise<number[]> {
  const [columns, rows] = voxelManager.dimensions;
  const isThere = (k: number) =>
    (voxelManager.getAtIndex(k * columns * rows) ?? null) !== null;
  const found = await Promise.all(
    slices.map(async (k) => {
      if (isThere(k)) return true;
      if (!imageIds[k]) return false;
      await loadImage(imageIds[k]);
      if (!isThere(k))
        throw new Error(
          `The image ${imageIds[k]} under the segmentation is not in the cache`
        );
      return true;
    })
  );
  return slices.filter((_, i) => found[i]);
}

/** The mask without its voxels on some slices. */
export function clearSlices(
  mask: Pixels,
  [columns, rows]: Types.Point3,
  slices: number[]
): Pixels {
  if (!slices.length) return mask;
  const size = columns * rows;
  const copy = (mask as Uint8Array).slice();
  for (const k of slices) copy.fill(0, k * size, (k + 1) * size);
  return copy;
}
