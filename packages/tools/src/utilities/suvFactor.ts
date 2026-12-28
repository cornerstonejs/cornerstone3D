import { cache, metaData } from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';

/** Whether a loader can scale the pixels of a PET image with this factor. */
export function isSuvFactor(suvbw: unknown): boolean {
  return Number.isFinite(suvbw) && (suvbw as number) > 0;
}

/** An image, or the image data of a viewport. */
type PreScaled = { preScale?: { scalingParameters?: { suvbw?: number } } };

/**
 * Whether the values of an image that a loader rescaled are in SUV body weight.
 *
 * The loader states the factor that it used. A patient weight or a dose of 0
 * gives a factor of 0 or Infinity, which it does not apply. An application can
 * also register a factor after the image was loaded, which changes no pixel. The
 * metadata answer only for an image that states no parameters.
 *
 * @param image - the image, by default the one in the cache
 */
export function isSuvScaledImage(
  imageId: string | undefined,
  image: PreScaled | undefined = imageId && cache.getImage(imageId)
): boolean {
  const applied =
    image?.preScale?.scalingParameters ??
    (imageId && metaData.get('scalingModule', imageId));

  return isSuvFactor(applied?.suvbw);
}

/** Whether the scaling of a volume says that its values are SUV. */
export function isSuvScaledVolume(volume: Pick<Types.IImageVolume, 'scaling'>) {
  const scaling = volume.scaling?.PT as Types.ScalingParameters | undefined;

  return !!scaling && (!('suvbw' in scaling) || isSuvFactor(scaling.suvbw));
}

/**
 * Whether a viewport shows a PET image, not a volume, whose values the loader
 * turned into SUV. An image that it only rescaled, to Bq/mL for example, is
 * not in SUV.
 */
export function showsSuvImage(viewport: Types.IViewport): boolean {
  const { getImageData, getCurrentImageId } =
    viewport as Partial<PlanarViewport>;
  const image = getImageData?.call(viewport);

  if (image?.metadata?.Modality !== 'PT' || !image.preScale?.scaled) {
    return false;
  }

  return isSuvScaledImage(getCurrentImageId?.call(viewport), image);
}
