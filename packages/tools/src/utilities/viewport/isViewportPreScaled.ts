import type { PlanarViewport, Types } from '@cornerstonejs/core';
import { cache, utilities } from '@cornerstonejs/core';

/**
 * Whether the voxels backing `targetId` in `viewport` are already pre-scaled
 * into modality units (e.g. SUV). An image target answers with what the loader
 * did to its pixels, a volume target with its SUV scaling (see
 * {@link utilities.getScalingDescriptor}). Returns false for families with no
 * scaling concept.
 */
function isViewportPreScaled(
  viewport: Types.IViewport,
  targetId: string
): boolean {
  if (targetId?.startsWith('imageId:')) {
    const image =
      cache.getImage(targetId.substring('imageId:'.length)) ??
      (viewport as PlanarViewport).getImageData?.();
    return !!image?.preScale?.scaled;
  }

  return !!utilities.getScalingDescriptor(viewport, targetId)?.isPreScaled;
}

export { isViewportPreScaled };
