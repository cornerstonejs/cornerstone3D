import type { mat3 } from 'gl-matrix';
import { getConfiguration } from '../init';
import type { IImageVolume, Point3 } from '../types';
import getSpacingInNormalDirection from './getSpacingInNormalDirection';
import getVoxelThicknessAlongNormal from './voxelSlab/getVoxelThicknessAlongNormal';

/**
 * The slice grid of a volume along a view-plane normal. Slice `k` is at the
 * depth `start + k * step` along the normal, for `k = 0..maxIndex`.
 */
export interface VolumeSliceGrid {
  /** The depth of slice 0 along the normal. */
  start: number;
  /** The distance between two adjacent slices. */
  step: number;
  /** The index of the last slice. */
  maxIndex: number;
}

/**
 * The depth along the normal that one index step on a voxel axis adds
 * (`|n · aᵢ| · spacingᵢ`), and the number of voxels on that axis.
 */
export interface VoxelDepthStep {
  step: number;
  count: number;
}

/**
 * The depth steps of the three voxel axes along `normal`. The rows of
 * `direction` are the voxel axes, as in getVoxelThicknessAlongNormal.
 */
export function getVoxelDepthSteps(
  direction: ArrayLike<number>,
  spacing: ArrayLike<number>,
  dimensions: ArrayLike<number>,
  normal: ArrayLike<number>
): VoxelDepthStep[] {
  return [0, 1, 2].map((axis) => ({
    step:
      Math.abs(
        direction[3 * axis] * normal[0] +
          direction[3 * axis + 1] * normal[1] +
          direction[3 * axis + 2] * normal[2]
      ) * spacing[axis],
    count: dimensions[axis],
  }));
}

// shortcut: only the first 16 voxels of each axis give the centre depth
// groups; a pattern that repeats after more than 16 voxels has groups closer
// than step / 16, and then no offset is clearly better than the centred grid.
const MAX_GROUP_INDEX = 16;
// The best offset replaces the centred grid only when it moves the worst
// voxel centre at least this fraction of the step nearer to its plane.
const MIN_OFFSET_GAIN = 1 / 16;
const GROUP_TOLERANCE = 1e-6;

/**
 * The groups of the voxel centre depths, modulo `step`, from the corner
 * voxel with the least depth: sorted values in `[0, step)`.
 */
function getCentreDepthGroups(
  voxelDepthSteps: VoxelDepthStep[],
  step: number
): number[] {
  const tolerance = step * GROUP_TOLERANCE;
  let groups = [0];

  for (const { step: axisStep, count } of voxelDepthSteps) {
    const n = Math.min(count, MAX_GROUP_INDEX);

    if (!(axisStep > tolerance) || n <= 1) {
      continue;
    }

    const next = [];
    for (const group of groups) {
      for (let i = 0; i < n; i++) {
        next.push((group + i * axisStep) % step);
      }
    }
    next.sort((a, b) => a - b);
    groups = next.filter(
      (value, i) =>
        (i === 0 || value - next[i - 1] > tolerance) && step - value > tolerance
    );
    if (!groups.length || groups[0] > tolerance) {
      groups.unshift(0);
    }
  }

  return groups;
}

/** The largest distance from the plane at `offset` to a group, modulo `step`. */
function getOffsetScore(groups: number[], step: number, offset: number) {
  let score = 0;
  for (const group of groups) {
    const d = (((group - offset) % step) + step) % step;
    score = Math.max(score, Math.min(d, step - d));
  }
  return score;
}

/**
 * The offset that puts the planes as near as possible to all groups: half a
 * step from the middle of the largest gap between two adjacent groups.
 */
function getBestOffset(groups: number[], step: number) {
  let gapStart = groups[groups.length - 1];
  let gap = groups[0] + step - gapStart;
  for (let i = 1; i < groups.length; i++) {
    if (groups[i] - groups[i - 1] > gap) {
      gap = groups[i] - groups[i - 1];
      gapStart = groups[i - 1];
    }
  }
  return gapStart + gap / 2 + step / 2;
}

/**
 * The grid with a plane at `min + offset`: slice 0 is the first plane after
 * `min - step / 2`, and slice `maxIndex` the last plane before
 * `max + step / 2`, so the planes cut every voxel and no plane is empty.
 */
function getOffsetGrid(
  min: number,
  max: number,
  step: number,
  offset: number
): VolumeSliceGrid {
  let o = ((offset % step) + step) % step;
  if (o > step / 2) {
    o -= step;
  }
  return {
    start: min + o,
    step,
    maxIndex: Math.max(
      0,
      Math.ceil((max - min + step / 2 - o) / step - GROUP_TOLERANCE) - 1
    ),
  };
}

/**
 * The distance between two adjacent slices along `normal`, from
 * `Cornerstone3DConfig.rendering.sliceStepMeasure`: the L1 voxel thickness
 * (`getVoxelThicknessAlongNormal`, the default) or the L2 projected spacing
 * (`getSpacingInNormalDirection`).
 */
export function getSliceStep(
  volume: IImageVolume | { direction: mat3; spacing: Point3 },
  normal: Point3
): number {
  return getConfiguration().rendering?.sliceStepMeasure === 'l2'
    ? getSpacingInNormalDirection(volume, normal)
    : getVoxelThicknessAlongNormal(volume, normal);
}

/**
 * Builds the slice grid that the planar and the legacy volume viewports share
 * (volume slice navigation spec, VSN-I-2).
 *
 * `min` and `max` are the projections of the corner voxel centres onto the
 * normal. The grid has `M = round((max - min) / step)` steps and is centred on
 * the volume: `start = min + (range - M * step) / 2`. The first and the last
 * slice are then the same distance from the centre, and when `range` is a
 * multiple of `step` (an axis-aligned view) `start` is `min`.
 *
 * A zero range, or a step that is not a positive number, gives one slice at
 * the centre.
 *
 * With `voxelDepthSteps`, an oblique normal can put some voxel centres exactly
 * half a step from the planes of the centred grid. A plane then only touches
 * those voxels on an edge, and no slice shows them (VSN-I-7). The grid then
 * moves to the offset that keeps every voxel centre nearest to its plane.
 * A normal along a voxel axis puts all centres in one depth group, and keeps
 * the centred grid (VSN-I-5).
 */
export default function getVolumeSliceGrid(
  min: number,
  max: number,
  step: number,
  voxelDepthSteps?: VoxelDepthStep[]
): VolumeSliceGrid {
  const range = max - min;
  const maxIndex =
    step > 0 && range > 0 ? Math.max(0, Math.round(range / step)) : 0;
  const centred = {
    start: min + (range - maxIndex * (step > 0 ? step : 0)) / 2,
    step,
    maxIndex,
  };

  if (!voxelDepthSteps || !(step > 0) || !(range > 0)) {
    return centred;
  }

  const groups = getCentreDepthGroups(voxelDepthSteps, step);
  if (groups.length < 2) {
    return centred;
  }

  // A grid is good when each voxel centre is at least `margin` inside the cut
  // of its plane, so that no voxel is only touched on an edge.
  const margin = step * MIN_OFFSET_GAIN;
  const scoreOf = (grid: VolumeSliceGrid) =>
    getOffsetScore(groups, step, grid.start - min);
  const isGood = (score: number) => score <= step / 2 - margin;

  const centredScore = scoreOf(centred);
  if (isGood(centredScore)) {
    return centred;
  }

  // The other centred grid: one slice more or less moves the planes by
  // `step / 2`, and the grid stays centred (VSN-U-5).
  const otherCount = centred.start - min > 0 || maxIndex === 0 ? 1 : -1;
  const other = {
    start: centred.start - (otherCount * step) / 2,
    step,
    maxIndex: maxIndex + otherCount,
  };
  const otherScore = scoreOf(other);
  if (isGood(otherScore)) {
    return other;
  }

  const best = getOffsetGrid(min, max, step, getBestOffset(groups, step));
  const bestScore = scoreOf(best);
  const symmetric = otherScore < centredScore ? other : centred;

  return isGood(bestScore) ||
    bestScore < Math.min(centredScore, otherScore) - margin
    ? best
    : symmetric;
}

/**
 * The index of the slice nearest to `depth`, `round((depth - start) / step)`,
 * clamped to `[0, maxIndex]`.
 */
export function getSliceGridIndex(
  { start, step, maxIndex }: VolumeSliceGrid,
  depth: number
): number {
  const index = Math.round((depth - start) / step);

  if (!(maxIndex > 0) || !Number.isFinite(index)) {
    return 0;
  }

  return Math.min(Math.max(0, index), maxIndex);
}

/**
 * The slice that a viewport opens on when no slice is requested:
 * `floor((maxIndex + 1) / 2)` in view order. For an even slice count this is
 * the upper of the two middle slices, as the OHIF `middle` preset.
 */
export function getInitialSliceGridIndex({ maxIndex }: VolumeSliceGrid) {
  return Math.floor((maxIndex + 1) / 2);
}
