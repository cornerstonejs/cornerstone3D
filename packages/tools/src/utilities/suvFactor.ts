import { metaData } from '@cornerstonejs/core';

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
