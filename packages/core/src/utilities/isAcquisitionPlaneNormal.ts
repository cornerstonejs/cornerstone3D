import { vec3 } from 'gl-matrix';
import type { IImageVolume, Point3 } from '../types';

/** @internal In a sheared grid the k direction joins slice origins. The normal is
 * perpendicular to the two in-plane axes. Preserve the slice order. */
export function acquisitionNormal(direction: ArrayLike<number>): Point3 {
  const normal = vec3.cross(
    vec3.create(),
    [direction[0], direction[1], direction[2]],
    [direction[3], direction[4], direction[5]]
  );
  const k = vec3.fromValues(direction[6], direction[7], direction[8]);
  const projection = vec3.dot(normal, k);
  if (!projection) return k as Point3;
  vec3.normalize(normal, normal);
  if (projection < 0) vec3.negate(normal, normal);
  return normal as Point3;
}

/**
 * Whether a view plane normal shows the acquisition plane of a volume.
 *
 * The tilt of the normal from the scan axis must move the plane by less than
 * half a slice across the in-plane extent of the volume. The planar viewport
 * draws the acquired frames of a reduced volume by this rule, so a caller that
 * asks "is this view in the acquisition plane" gets the same answer as the
 * render. Either direction of the scan axis counts.
 *
 * The 0.99 tolerance of the legacy `VolumeViewport.isInAcquisitionPlane` of
 * 5.x is wider, and it
 * still decides whether a reference to an image counts as the view.
 */
export function isAcquisitionPlaneNormal(
  imageVolume: Pick<IImageVolume, 'direction' | 'dimensions' | 'spacing'>,
  viewPlaneNormal: Point3
): boolean {
  const { direction, dimensions, spacing } = imageVolume;
  const scanAxis = acquisitionNormal(direction);
  const cos = Math.abs(vec3.dot(scanAxis, viewPlaneNormal as unknown as vec3));
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
  const halfDiagonal =
    Math.hypot(dimensions[0] * spacing[0], dimensions[1] * spacing[1]) / 2;

  const separation =
    spacing[2] * vec3.dot(scanAxis, [direction[6], direction[7], direction[8]]);
  return sin * halfDiagonal < separation / 2;
}
