import type { Types } from '@cornerstonejs/core';

/**
 * Checks if two ViewReference objects are equal based on the most important attributes:
 * FrameOfReferenceUID, referencedImageId, and viewPlaneNormal.
 *
 * @param a The first ViewReference
 * @param b The second ViewReference
 * @returns True if the key attributes are equal, false otherwise
 */
export function areViewReferencesEqual(
  a: Types.ViewReference,
  b: Types.ViewReference
): boolean {
  if (!a || !b) {
    return false;
  }

  if (a.FrameOfReferenceUID !== b.FrameOfReferenceUID) {
    return false;
  }

  if (
    a.displaySetId !== b.displaySetId ||
    a.dimensionGroupNumber !== b.dimensionGroupNumber
  )
    return false;
  if (a.referencedImageId !== b.referencedImageId) {
    return false;
  }

  if (!a.viewPlaneNormal || !b.viewPlaneNormal) {
    return false;
  }

  if (a.viewPlaneNormal.length !== b.viewPlaneNormal.length) {
    return false;
  }

  for (let i = 0; i < a.viewPlaneNormal.length; i++) {
    if (a.viewPlaneNormal[i] !== b.viewPlaneNormal[i]) {
      return false;
    }
  }

  // An image ID alone cannot identify an oblique or image-less slice.
  if (a.cameraFocalPoint && b.cameraFocalPoint) {
    const distance = a.viewPlaneNormal.reduce(
      (sum, n, i) => sum + n * (a.cameraFocalPoint[i] - b.cameraFocalPoint[i]),
      0
    );
    if (Math.abs(distance) > 1e-3) return false;
  } else if (!a.referencedImageId && a.sliceIndex !== b.sliceIndex)
    return false;
  return true;
}
