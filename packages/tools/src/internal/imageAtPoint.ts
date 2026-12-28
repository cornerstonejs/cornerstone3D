import { Enums, utilities, type Types } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

/**
 * The image of a planar viewport whose plane is closest to a point, while
 * the view is in the plane of its images: the image that a measurement at
 * the point references, and the image to go to for the point. A viewport
 * that draws its images as they are and one that cuts them from their volume
 * give the same image. Undefined in another plane, where a slice shows no
 * image, and for another family.
 */
export function getImageIdAtPoint(
  viewport: Types.IViewport,
  point: Types.Point3
): string | undefined {
  if (
    viewport.type !== Enums.ViewportType.PLANAR ||
    !utilities.isInAcquisitionPlane(viewport)
  ) {
    return;
  }

  const planarViewport = viewport as PlanarViewport;
  const imageIndex = utilities.getClosestStackImageIndexForPoint(
    point,
    planarViewport
  );

  return typeof imageIndex === 'number' && imageIndex >= 0
    ? planarViewport.getImageIds()[imageIndex]
    : undefined;
}
