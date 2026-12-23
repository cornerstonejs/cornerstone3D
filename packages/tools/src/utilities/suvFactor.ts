import { metaData } from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';

/** Whether a loader can scale the pixels of a PET image with this factor. */
export function isSuvFactor(suvbw: unknown): boolean {
  return Number.isFinite(suvbw) && (suvbw as number) > 0;
}

/**
 * Whether the metadata of an image give a factor from its rescaled values to
 * SUV body weight. A patient weight or a dose of 0 gives 0 or Infinity, which
 * the loaders do not apply, so such an image is not in SUV.
 */
export function hasSuvFactor(imageId: string | undefined): boolean {
  return (
    !!imageId && isSuvFactor(metaData.get('scalingModule', imageId)?.suvbw)
  );
}

/**
 * Whether a viewport shows a PET image, not a volume, whose values the loader
 * turned into SUV. An image that it only rescaled, to Bq/mL for example, is
 * not in SUV. The factor is the one that the loader used, or the one of the
 * metadata when the loader does not say.
 */
export function showsSuvImage(viewport: Types.IViewport): boolean {
  const { getImageData, getCurrentImageId } =
    viewport as Partial<PlanarViewport>;
  const image = getImageData?.call(viewport);

  if (image?.metadata?.Modality !== 'PT' || !image.preScale?.scaled) {
    return false;
  }

  const { scalingParameters } = image.preScale;

  return scalingParameters
    ? isSuvFactor(scalingParameters.suvbw)
    : hasSuvFactor(getCurrentImageId?.call(viewport));
}
