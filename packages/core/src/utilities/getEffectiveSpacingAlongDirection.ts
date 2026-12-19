import type { mat3 } from 'gl-matrix';
import { vec3 } from 'gl-matrix';
import { getWorldToIndexTransform } from '../internal/gridTransform';
import type { IImageVolume, Point3 } from '../types';

/**
 * The distance you must travel along `direction` to cross one voxel-equivalent
 * of the volume's grid.
 *
 * For a unit direction `d` and the linear index-to-world transform `M`:
 *
 * ```
 *   s_eff = 1 / length(inverse(M) * d)
 * ```
 *
 * This is the reciprocal of the rate at which grid boundaries are crossed, so
 * it is the right quantity for choosing a sampling step along an arbitrary
 * direction: sample at `s_eff` and you visit one voxel-equivalent per step no
 * matter how the direction is oriented relative to the grid. It reduces to `sᵢ`
 * exactly when `d` is parallel to axis `i`, including on a sheared grid.
 *
 * This is the third of three "spacing along a direction" measures in the
 * codebase, and they answer different questions:
 *
 * - {@link getSpacingInNormalDirection} - the L2 length of the projected
 *   spacing vector, `sqrt( Σᵢ (d · aᵢ · sᵢ)² )`. "How far does the camera dolly
 *   before it sees a new set of voxels."
 * - `getVoxelThicknessAlongNormal` - the L1 length,
 *   `Σᵢ |d · aᵢ| · sᵢ`. How far a single voxel *reaches* along the direction,
 *   which is what a voxel/slab overlap test needs.
 * - this one - the harmonic form. How far to step to cross one voxel.
 *
 * On orthogonal grids all three agree when `d` is parallel to a voxel axis, and diverge for oblique
 * directions.
 *
 * @param volume - The volume, or anything carrying its `direction` and `spacing`.
 * @param direction - The direction to measure along. Assumed to be a unit vector.
 * @returns The effective spacing along `direction`, in world units (mm).
 */
export default function getEffectiveSpacingAlongDirection(
  volume: IImageVolume | { direction: mat3 | number[]; spacing: Point3 },
  direction: Point3
): number {
  const inverse = getWorldToIndexTransform(volume);
  if (!inverse) return NaN;
  return 1 / vec3.length(vec3.transformMat3([0, 0, 0], direction, inverse));
}
