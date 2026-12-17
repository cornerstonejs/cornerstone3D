import type { IImage } from '../types';

/**
 * Sets image.isPreScaled from image.preScale.scaled, which the image loader
 * sets when it bakes the modality rescale into the pixel values. The CPU
 * renderers (generateLut, computeAutoVoi, getDefaultViewport and the fill
 * functions) read image.isPreScaled. Without the flag they apply the slope and
 * the intercept again, and a CT image renders far too dark.
 *
 * @param image - The image to mark. The function changes image.isPreScaled.
 * @param keepExisting - Keep a true isPreScaled that the caller already set.
 */
export default function markImagePreScaled(
  image: IImage,
  keepExisting = false
): void {
  image.isPreScaled =
    (keepExisting && image.isPreScaled) || image.preScale?.scaled;
}
