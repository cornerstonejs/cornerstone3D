import type { mat3 } from 'gl-matrix';
import { getConfiguration } from '../init';
import type { Point3 } from '../types';
import getSpacingInNormalDirection from './getSpacingInNormalDirection';
import { EDGE_TOLERANCE } from './sliceBand';
import getVoxelThicknessAlongNormal from './voxelSlab/getVoxelThicknessAlongNormal';

/**
 * The slices of a volume along a view plane normal. Every slice position,
 * slice index and slice count of a volume view comes from it, so that the
 * scroll, the snap, the reported index, the slice count, the default slice
 * and the cut of a surface all meet the same planes.
 *
 * Slice `k` (0 to `maxSliceIndex`) lies at the projection `start + k * step`
 * on the normal. `min` and `max` are the smallest and the largest projection
 * of the centres of the corner voxels.
 */
type VolumeSliceGrid = {
  min: number;
  max: number;
  start: number;
  step: number;
  maxSliceIndex: number;
};

/**
 * The distance between two adjacent slices of a volume along a view plane
 * normal, by `rendering.sliceStepMeasure`: `'l1'` (the default) the thickness
 * of one voxel along the normal (`getVoxelThicknessAlongNormal`), `'l2'` the
 * length of the projected spacing (`getSpacingInNormalDirection`). The two
 * are equal for a normal along a voxel axis.
 */
function getSliceStepAlongNormal(
  volume: { direction: mat3 | ArrayLike<number>; spacing: Point3 },
  viewPlaneNormal: Point3
): number {
  const geometry = volume as { direction: mat3; spacing: Point3 };

  return getConfiguration().rendering?.sliceStepMeasure === 'l2'
    ? getSpacingInNormalDirection(geometry, viewPlaneNormal)
    : getVoxelThicknessAlongNormal(geometry, viewPlaneNormal);
}

/**
 * The slice grid of a range of projections with a step: `M = round(range /
 * step)` steps, so `M + 1` slices, centred on the range: the first slice is
 * `(range - M * step) / 2` past `min`, so the first and the last slice are the
 * same distance from the ends of the range. For a normal along a voxel axis
 * the range is a whole number of steps and the slices are the centres of the
 * voxels.
 */
function getSliceGrid(min: number, max: number, step: number): VolumeSliceGrid {
  const range = max - min;
  const maxSliceIndex =
    step > 0 && range > 0 ? Math.max(0, Math.round(range / step)) : 0;

  return {
    min,
    max,
    step,
    maxSliceIndex,
    start: min + (range - maxSliceIndex * step) / 2,
  };
}

/** A range of depths, as fractions of a step from a slice to the next one. */
type DepthSpan = [from: number, to: number];

/**
 * Voxel centres that lie closer together than this part of a step count as
 * one group. A border between two slices gains nothing from a smaller gap.
 */
const SMALLEST_GAP = 1 / 256;

/**
 * How far, in steps, the borders between the slices stay from every voxel
 * centre, where that is possible: a voxel then shows on its slice with a
 * width that a screen can draw.
 */
const CLEARANCE = 1 / 16;

/** The gaps of the last views, as one frame asks for them many times. */
const knownGaps = new Map<string, DepthSpan[]>();
const KNOWN_VIEWS = 32;

/** The part of a step past the last whole one. */
const fraction = (depth: number) => depth - Math.floor(depth);

/** The spans of both lists, joined where no `SMALLEST_GAP` lies between. */
function joinSpans(spans: DepthSpan[]): DepthSpan[] {
  const joined: DepthSpan[] = [];

  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = joined[joined.length - 1];

    if (last && from - last[1] < SMALLEST_GAP) {
      last[1] = Math.max(last[1], to);
    } else {
      joined.push([from, to]);
    }
  }

  return joined;
}

/** The spans, all moved by a part of a step. One over the end is cut there. */
function moveSpans(spans: DepthSpan[], shift: number): DepthSpan[] {
  return spans.flatMap(([from, to]): DepthSpan[] => {
    const start = fraction(from + shift);
    const end = start + to - from;

    return end > 1
      ? [
          [start, 1],
          [0, end - 1],
        ]
      : [[start, end]];
  });
}

/**
 * The gaps between the voxel centres of a volume in depth, counted in steps
 * from the first corner and without the whole steps: where a border between
 * two slices can lie and meet no voxel centre.
 *
 * @param depths - The depth of one voxel along each volume axis, in steps
 * @param dimensions - The number of voxels along each volume axis
 */
function getDepthGaps(
  depths: number[],
  dimensions: ArrayLike<number>
): DepthSpan[] {
  const view = `${depths}|${Array.from(dimensions)}`;
  const known = knownGaps.get(view);

  if (known) {
    return known;
  }

  let spans: DepthSpan[] = [[0, 0]];

  depths.forEach((depth, axis) => {
    // The voxels 0 to `reach - 1` of the axis are in. Each pass doubles them.
    for (let reach = 1; reach < dimensions[axis]; ) {
      const added = Math.min(reach, dimensions[axis] - reach);

      spans = joinSpans([...spans, ...moveSpans(spans, added * depth)]);
      reach += added;
    }
  });

  const gaps = spans
    .map(
      ([, to], index): DepthSpan => [
        to,
        spans[index + 1]?.[0] ?? 1 + spans[0][0],
      ]
    )
    .filter(([from, to]) => to - from >= SMALLEST_GAP);

  if (knownGaps.size >= KNOWN_VIEWS) {
    knownGaps.delete(knownGaps.keys().next().value);
  }

  knownGaps.set(view, gaps);

  return gaps;
}

/**
 * The slice grid of a volume (`getSliceGrid`), placed so that every voxel
 * shows on one slice. A step of one voxel thickness gives each voxel centre
 * one slice, but a centre on the border between two slices is on neither: the
 * planes only touch its voxel on an edge. At 45 degrees that is half of the
 * voxels of a volume with an odd number of rows. So the borders keep a
 * distance from the voxel centres, by the first of these grids that does:
 *
 * 1. the grid centred on the range, which a view along a volume axis keeps;
 * 2. the centred grid with one slice more or less, half a step further;
 * 3. the grid with its borders in the middle of the widest gap between the
 *    voxel centres, which is not centred.
 *
 * Where the voxel centres leave no wide gap, the grid stays centred, unless
 * the widest gap is much better.
 *
 * @param depths - The signed depth of one voxel along each volume axis, on
 *   the view plane normal
 * @param dimensions - The number of voxels along each volume axis
 */
function getVoxelSliceGrid(
  min: number,
  max: number,
  step: number,
  depths: number[],
  dimensions: ArrayLike<number>
): VolumeSliceGrid {
  const centred = getSliceGrid(min, max, step);
  const steps = depths.map((depth) => Math.abs(depth) / step);
  const isVoxelStep =
    Math.abs(steps.reduce((sum, depth) => sum + depth, 0) - 1) < 1e-6;

  // A shorter step, as `'l2'` gives, leaves no voxel between two slices.
  if (!isVoxelStep || !(max > min)) {
    return centred;
  }

  const gaps = getDepthGaps(steps, dimensions);
  const getClearance = ({ start }: VolumeSliceGrid) => {
    const border = fraction((start - min) / step + 0.5);
    const gap = gaps.find(([from, to]) => border >= from && border <= to);

    return gap ? Math.min(border - gap[0], gap[1] - border) : 0;
  };
  const clearance = getClearance(centred);

  if (!gaps.length || clearance >= CLEARANCE) {
    return centred;
  }

  const added = centred.start > min || !centred.maxSliceIndex ? 1 : -1;
  const other = {
    ...centred,
    maxSliceIndex: centred.maxSliceIndex + added,
    start: centred.start - (added * step) / 2,
  };

  if (getClearance(other) >= CLEARANCE) {
    return other;
  }

  const width = ([from, to]: DepthSpan) => to - from;
  const widest = Math.max(...gaps.map(width));

  if (widest / 2 < CLEARANCE && widest / 2 <= 4 * clearance) {
    return centred;
  }

  // Two gaps can be equally wide. The first one along the first volume axis
  // counts, so that the view from the other side has the same slices.
  const range = (max - min) / step;
  const [from, to] = gaps.find((gap) => width(gap) > widest - 1e-6);
  const isReversed = depths.find((depth) => Math.abs(depth) > 1e-3 * step) < 0;
  const border = isReversed ? range - (from + to) / 2 : (from + to) / 2;
  const first = fraction(border) - 0.5;

  return {
    ...centred,
    start: min + first * step,
    maxSliceIndex: Math.max(0, Math.ceil(range + 0.5 - first) - 1),
  };
}

/**
 * The number of the slice of a grid nearest to a projection on the normal,
 * counted on past both ends. A projection halfway between two slices belongs
 * to the one beyond it along the normal, with the tolerance of the slice band
 * (`isDepthInSliceBand`): the one rule that says which slice a position is
 * on, for the index of a view, for a scroll and for the annotations and the
 * contour cuts of the slice.
 */
function getNearestGridSlice(
  { start, step }: Pick<VolumeSliceGrid, 'start' | 'step'>,
  projection: number
): number {
  return Math.floor((projection - start) / step + (1 + EDGE_TOLERANCE) / 2);
}

/**
 * The index of the slice of a grid nearest to a projection on the normal
 * (`getNearestGridSlice`), kept between the first and the last slice.
 */
function getGridSliceIndex(grid: VolumeSliceGrid, projection: number): number {
  const { maxSliceIndex, step } = grid;

  if (!(maxSliceIndex > 0) || !(step > 0)) {
    return 0;
  }

  const index = getNearestGridSlice(grid, projection);

  return Math.min(
    Math.max(Number.isFinite(index) ? index : 0, 0),
    maxSliceIndex
  );
}

/**
 * The projection on the normal of a slice of a grid.
 */
function getGridSliceProjection(grid: VolumeSliceGrid, index: number): number {
  return grid.start + index * grid.step;
}

/**
 * The slice that a view of a grid opens on: the middle slice counted along
 * the view, `floor((M + 1) / 2)`, the same slice for either direction of the
 * normal when the count is odd, and the upper of the two middle slices in
 * view order when it is even.
 */
function getDefaultGridSliceIndex(grid: VolumeSliceGrid): number {
  return Math.floor((grid.maxSliceIndex + 1) / 2);
}

export {
  getSliceStepAlongNormal,
  getSliceGrid,
  getVoxelSliceGrid,
  getNearestGridSlice,
  getGridSliceIndex,
  getGridSliceProjection,
  getDefaultGridSliceIndex,
};
export type { VolumeSliceGrid };
