import type { Types } from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/core';
import getViewportICamera from './getViewportICamera';

const { isEqual } = utilities;

const acquisitionMapping = {
  toIJK: (ijkPrime) => ijkPrime,
  fromIJK: (ijk) => ijk,
  type: 'acquistion',
};

const jkMapping = {
  toIJK: ([j, k, i]) => [i, j, k],
  fromIJK: ([i, j, k]) => [j, k, i],
  type: 'jk',
};

const ikMapping = {
  toIJK: ([i, k, j]) => [i, j, k],
  fromIJK: ([i, j, k]) => [i, k, j],
  type: 'ik',
};

/**
 * This function returns a set of functions that normalize the viewport plane
 * into  `i', j', k'` from the image space `i,j,k` such that
 * `i', j'` are within viewport indices corresponding to 1 pixel distance on
 * the underlying view space.
 * As well, the function returns a dimension for the total view space that
 * corresponds to a `[0,dimension)` index for the given bounds.
 *
 * Basically, this allows creating a view or even instantiating a non-acquisition
 * plane representation of an MPR view.
 */
export default function normalizeViewportPlane(
  viewport: Types.IViewport,
  boundsIJK: Types.BoundsIJK
) {
  // A caller that works on a private mask can pass an object that is no
  // viewport. It has no plane, as before the view reference was read here.
  const { viewPlaneNormal } =
    typeof viewport?.getViewReference === 'function'
      ? getViewportICamera(viewport)
      : ({} as ReturnType<typeof getViewportICamera>);
  if (!viewPlaneNormal) {
    // A viewport with no plane shows its images as they were acquired.
    return { ...acquisitionMapping, boundsIJKPrime: boundsIJK };
  }
  // The axes of the image data of the viewport: those of the image on
  // display where it draws its images as they are, those of the volume where
  // it cuts them from it. The view normal along the slice axis is the plane
  // of the images either way.
  const direction = (
    viewport as { getImageData?: () => { direction?: ArrayLike<number> } }
  ).getImageData?.()?.direction;
  const isAlongAxis = (axis: number) =>
    direction
      ? isEqual(
          Math.abs(
            viewPlaneNormal[0] * direction[axis * 3] +
              viewPlaneNormal[1] * direction[axis * 3 + 1] +
              viewPlaneNormal[2] * direction[axis * 3 + 2]
          ),
          1
        )
      : isEqual(Math.abs(viewPlaneNormal[axis]), 1);
  // This doesn't really handle non-coplanar views, but it sort of works even for those, so leave it for now.
  const mapping =
    (isAlongAxis(0) && jkMapping) ||
    (isAlongAxis(1) && ikMapping) ||
    (isAlongAxis(2) && acquisitionMapping);
  if (!mapping) {
    // Non-orthogonal to acquisition plane isn't handled, but doesn't prevent
    // options from working, so return an error indicator.
    return {
      toIJK: null,
      boundsIJKPrime: null,
      fromIJK: null,
      error: `Only mappings orthogonal to acquisition plane are permitted, but requested ${viewPlaneNormal}`,
    };
  }

  return { ...mapping, boundsIJKPrime: mapping.fromIJK(boundsIJK) };
}
