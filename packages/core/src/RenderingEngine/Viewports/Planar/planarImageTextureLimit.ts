import type { IImage } from '../../../types';
import { getRenderingCapabilities } from '../../../utilities/renderingCapabilities';

/**
 * The longest side of each image that was found to be larger than the
 * largest 2D texture of the device, by image id. The size of an image is
 * known for certain only once it is loaded.
 */
const longestSides = new Map<string, number>();

/** Whether WebGL refuses a 2D texture with a side of this many pixels. */
function isOverTextureSize(side: number): boolean {
  const { webgl, maxTextureSize } = getRenderingCapabilities();

  return webgl && maxTextureSize > 0 && side > maxTextureSize;
}

/**
 * Remembers for `hasImageOverTextureSize` whether a loaded image is larger
 * than the largest 2D texture of the device, so that WebGL cannot draw it.
 * An image id can name another image later, as the ids of local files do.
 *
 * @returns whether it is larger
 */
export function noteImageTextureSize(
  image: Pick<IImage, 'imageId' | 'columns' | 'rows'>
): boolean {
  const side = Math.max(image.columns, image.rows);

  if (!isOverTextureSize(side)) {
    longestSides.delete(image.imageId);
    return false;
  }

  longestSides.set(image.imageId, side);

  return true;
}

/** Whether `noteImageTextureSize` found one of these images too large. */
export function hasImageOverTextureSize(imageIds: string[]): boolean {
  return (
    longestSides.size > 0 &&
    imageIds.some((imageId) => isOverTextureSize(longestSides.get(imageId)))
  );
}
