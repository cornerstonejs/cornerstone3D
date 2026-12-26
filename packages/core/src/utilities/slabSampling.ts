import type { IImageVolume, Point3 } from '../types';
import { resolveSlabThickness } from '../RenderingEngine/Viewports/Planar/planarVolumeSliceBlendMode';

type Grid = Pick<IImageVolume, 'spacing' | 'dimensions'>;
type Reach = { low: number; high: number };

// The same constants are used to generate the WebGL reslice shader.
// On an oblique ray a voxel centre can fall between samples. Limit the
// peak error on a linear ramp to 1/16 of the change across a voxel.
export const OBLIQUE_SAMPLES_PER_VOXEL = 8;
// A rotating MIP samples twice per voxel until the view settles. The
// standing shader and the CPU sampler always use the full density above.
export const INTERACTIVE_MIP_SAMPLES_PER_VOXEL = 2;
export const RAY_AXIS_TOLERANCE = 1e-5;
export const SLAB_ENDPOINT_TOLERANCE = 1e-5;
const MAX_SAMPLES_PER_SIDE = 1_048_576;

/**
 * normalStep is the index displacement for one millimetre along the
 * normalized world ray, including any tilt or shear in the transform.
 * The largest component sets the distance at which an axis advances
 * one voxel. The spacing used for scrolling is a different quantity.
 */
export function getSlabStep(normalStep: Point3): number {
  const [i, j, k] = normalStep.map(Math.abs);
  const fastest = Math.max(i, j, k);
  if (!(fastest > 0 && Number.isFinite(fastest))) {
    throw new RangeError(
      'The slab normal must have a finite, non-zero index displacement'
    );
  }
  const oblique = i + j + k - fastest > RAY_AXIS_TOLERANCE * fastest;
  return 1 / (fastest * (oblique ? OBLIQUE_SAMPLES_PER_VOXEL : 1));
}

function countOnOneSide(half: number, step: number, reach: number) {
  if (!half || reach <= 0) return 0;
  if (!(step > 0 && Number.isFinite(step))) {
    throw new RangeError(
      'Slab sample spacing must be a finite positive distance'
    );
  }
  // Never allocate or iterate in proportion to an arbitrary user distance.
  const count = Math.max(
    1,
    Math.ceil(Math.min(reach, half) / step - SLAB_ENDPOINT_TOLERANCE)
  );
  if (!Number.isSafeInteger(count) || count > MAX_SAMPLES_PER_SIDE) {
    throw new RangeError('Slab sample count exceeds the supported grid size');
  }
  return count;
}

function gridExtent(volume: Grid): number {
  // When no cut plane is known, the sum of the three edge lengths bounds
  // every chord, including a non-orthogonal grid.
  return volume.dimensions.reduce(
    (sum, size, axis) => sum + size * volume.spacing[axis],
    0
  );
}

/** Work estimate for an axis through a grid, without allocating the offsets. */
export function getSlabSampleCount(
  volume: Grid,
  thickness: number,
  step: number,
  axis?: number
): number {
  const half = resolveSlabThickness(thickness) / 2;
  if (thickness <= Math.min(...volume.spacing)) return 1;
  const reach =
    axis === undefined ? gridExtent(volume) : volume.dimensions[axis] * step;
  const count = 1 + 2 * countOnOneSide(half, step, reach);
  return axis === undefined
    ? count
    : Math.min(count, volume.dimensions[axis] + 1);
}

/**
 * Visit the focal plane and symmetric pairs at multiples of the step, with
 * the last pair on the two physical faces when they are between samples.
 * Skipping a position outside the data never shifts any other position.
 */
export function getSlabSampleOffsets(
  volume: Grid,
  thickness: number,
  step = Math.min(...volume.spacing),
  range?: Reach
): number[] {
  const half = resolveSlabThickness(thickness) / 2;
  const offsets = [0];
  // As in the single-frame path, a sub-voxel thickness is one slice.
  if (thickness <= Math.min(...volume.spacing)) return offsets;
  const extent = range ? 0 : gridExtent(volume);
  const { low, high } = range ?? { low: -extent, high: extent };
  const count = countOnOneSide(half, step, Math.max(-low, high));
  for (let i = 1; i <= count; i++) {
    const distance = i * step;
    const offset =
      distance >= half - step * SLAB_ENDPOINT_TOLERANCE ? half : distance;
    if (-offset >= low && -offset <= high) offsets.push(-offset);
    if (offset >= low && offset <= high) offsets.push(offset);
  }
  return offsets;
}
