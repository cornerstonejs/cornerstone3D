import {
  createLayerReducer,
  createRowProjector,
  vectorRange,
} from './sampleVolumeSimd';
import {
  COMBINE_MAXIMUM,
  COMBINE_MINIMUM,
  COMBINE_SUM,
  createRowSampler,
  createFrameSampler,
  RowSample,
} from './sampleVolumeRows';
import { SlabTypes } from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper/Constants';
import { vec3 } from 'gl-matrix';
import InterpolationType from '../enums/InterpolationType';
import type BlendModes from '../enums/BlendModes';
import {
  NEAREST_VOXEL_TIE_EPSILON,
  SOURCE_SLICE_INDEX_TOLERANCE,
} from '../RenderingEngine/Viewports/Planar/planarCPUVolumeSamplingUtils';
import { mapBlendModeToSlabType } from '../RenderingEngine/Viewports/Planar/planarVolumeSliceBlendMode';
import type { IImageVolume, PixelDataTypedArray, Point3 } from '../types';
import sampleVolumeGrid, {
  getFrameArray,
  getReadableFrames,
  getWholeSpan,
  getWholeStepAxis,
  isIndexInsideVolume,
  sampleStraightCutGrid,
} from './sampleVolumeGrid';
import { transformWorldToIndexContinuous } from './transformWorldToIndex';
import type { VolumeSliceGeometry } from './volumeSliceGeometry';

type VolumeSliceSlab = {
  /** Slab thickness in mm, centred on the plane of the geometry. */
  thickness: number;
  /** MAXIMUM_INTENSITY_BLEND, MINIMUM_INTENSITY_BLEND or AVERAGE_INTENSITY_BLEND. */
  blendMode: BlendModes;
  /**
   * The distance in mm between two samples along the normal. When it is set,
   * the samples lie evenly at 0, +-sampleSpacing, +-2 sampleSpacing and so on,
   * as far from the plane as the samples of the GPU volume path reach (about
   * the thickness on each side), and the samples that lie outside the volume
   * for every pixel are not taken (`getEvenSlabOffsets`). When it is not set,
   * the samples lie where the vtk.js image reslice mapper takes them, so that
   * the picture is that of the GPU volume path (`getSlabSampleOffsets`).
   */
  sampleSpacing?: number;
};

type SampleVolumeSliceOptions = {
  volume: IImageVolume;
  geometry: VolumeSliceGeometry;
  /** NEAREST or LINEAR. Default NEAREST. */
  interpolationType?: InterpolationType;
  /** Array to fill. A new one of the volume's array type is made when it is missing or has another length. */
  pixelData?: PixelDataTypedArray;
  /** Value of a pixel that lies outside the volume. Default 0. */
  outsideValue?: number;
  slab?: VolumeSliceSlab;
  /**
   * When true, a sample of an integer volume that mixes voxels keeps its
   * fraction: the pixels are a Float32Array and are not rounded. A sample
   * mixes voxels when it is linear and its grid does not lie on voxel
   * centres, when it is a linear slab, or when it is an average slab. Any
   * other sample, such as a straight cut on a slice of voxels, keeps the
   * array type of the volume. Default false, which rounds such a sample.
   */
  keepFractions?: boolean;
};

type SampledVolumeSlice = {
  pixelData: PixelDataTypedArray;
  min: number;
  max: number;
};

type SliceArrayType = new (length: number) => PixelDataTypedArray;

const WHOLE_INDEX_EPSILON = 1e-9;

/**
 * The largest index change per millimetre of the slab normal, and the largest
 * change of the slab axis coordinate across a grid, that still count as none
 * for a straight cut. It is far above the rounding of the world to index
 * transform and far below the tilt of any view that is not along an axis.
 */
const STRAIGHT_SLAB_EPSILON = 1e-6;

type SliceGrid = {
  startIndex: Point3;
  columnStep: Point3;
  rowStep: Point3;
  normalStep: Point3;
};

/** What a sample of a slice takes and gives, before any voxel is read. */
type SlicePlan = {
  grid: SliceGrid;
  slabType?: SlabTypes;
  /** The distances along the normal of the layers that are sampled, 0 first. */
  offsets: number[];
  ArrayType: SliceArrayType;
  round: boolean;
};

/** The range of layer offsets that can reach the volume. */
type LayerReach = {
  low: number;
  high: number;
};

/**
 * Returns the point reached from a start point after a step along a direction,
 * in double precision.
 */
function stepAlong(start: Point3, direction: Point3, distance: number): Point3 {
  return vec3.scaleAndAdd(
    [0, 0, 0] as unknown as vec3,
    start as unknown as vec3,
    direction as unknown as vec3,
    distance
  ) as Point3;
}

/**
 * Moves each coordinate of a voxel index that lies within WHOLE_INDEX_EPSILON
 * of a whole number onto that number. A slice along a volume axis then gives
 * sampleVolumeGrid whole steps and a whole start index, which it reads as a
 * straight cut, in place of steps that miss a whole number by the rounding of
 * the world to index transform. The move is far below anything that changes
 * a nearest sample, and changes a linear sample by less than 1e-9 of the
 * difference of two voxels.
 */
function snapToWholeIndex(index: Point3): Point3 {
  return index.map(snapToWholeNumber) as Point3;
}

/** One coordinate of `snapToWholeIndex`. */
function snapToWholeNumber(value: number): number {
  const whole = Math.round(value);

  return Math.abs(value - whole) < WHOLE_INDEX_EPSILON ? whole : value;
}

/**
 * Returns the index axis that a step follows when the step moves along one
 * axis only, or -1 for any other step.
 */
function getStepAxis(step: Point3): number {
  const axes = [0, 1, 2].filter((axis) => step[axis] !== 0);

  return axes.length === 1 ? axes[0] : -1;
}

/**
 * Puts the first pixel of a straight cut on the centre of its slice of voxels
 * when it lies within SOURCE_SLICE_INDEX_TOLERANCE of that centre. A cut is
 * straight when a row and a column each follow one axis of the volume.
 *
 * The focal point of a camera carries single precision rounding, so a view
 * that scrolls from slice to slice lies a few millionths of a voxel off the
 * centre of each slice. sampleVolumeGrid would then mix two slices of voxels
 * with a weight near zero, at several times the cost of a copy. The CPU
 * volume path decides with the same tolerance that a plane lies on a slice.
 * The move changes a linear sample by at most the tolerance times the
 * difference of two neighbouring voxels.
 */
function snapStraightCutToSlice(
  startIndex: Point3,
  columnStep: Point3,
  rowStep: Point3
): Point3 {
  const columnAxis = getStepAxis(columnStep);
  const rowAxis = getStepAxis(rowStep);

  if (columnAxis < 0 || rowAxis < 0 || columnAxis === rowAxis) {
    return startIndex;
  }

  const fixedAxis = 3 - columnAxis - rowAxis;
  const whole = Math.round(startIndex[fixedAxis]);

  if (Math.abs(startIndex[fixedAxis] - whole) > SOURCE_SLICE_INDEX_TOLERANCE) {
    return startIndex;
  }

  const snapped = [...startIndex] as Point3;

  snapped[fixedAxis] = whole;

  return snapped;
}

/**
 * The continuous voxel index of the first pixel of the layer of a slab that
 * lies `offset` mm along the normal from the plane of a grid, snapped
 * (`snapToWholeIndex`); for a straight cut (`straightAxis`, from
 * `getStraightSlabAxis`, -1 for any other grid) its coordinate on the slab
 * axis is also moved onto a whole number within SOURCE_SLICE_INDEX_TOLERANCE,
 * as the plane itself is (`snapStraightCutToSlice`). The layers of a slab
 * that steps by the voxels lie whole multiples of the voxel spacing along the
 * normal apart, but the volume holds its spacing in double precision and
 * vtk.js its index matrix in single precision, so each step misses a voxel
 * centre by about 1e-8 of a voxel: without the move each layer would mix two
 * planes with a weight of about 1e-8, at the cost of a mix. The move changes a
 * sample by at most the tolerance times the difference of two voxels.
 */
function getSlabLayerStart(
  grid: SliceGrid,
  offset: number,
  straightAxis: number
): Point3 {
  const start = snapToWholeIndex([
    grid.startIndex[0] + offset * grid.normalStep[0],
    grid.startIndex[1] + offset * grid.normalStep[1],
    grid.startIndex[2] + offset * grid.normalStep[2],
  ]);

  if (straightAxis >= 0) {
    const whole = Math.round(start[straightAxis]);

    if (Math.abs(start[straightAxis] - whole) <= SOURCE_SLICE_INDEX_TOLERANCE) {
      start[straightAxis] = whole;
    }
  }

  return start;
}

/**
 * Turns the world geometry of a slice into the continuous voxel index of its
 * first pixel and the change of that index from one pixel to the next along a
 * row, from one row to the next and for one millimetre along the normal.
 */
function getSliceGrid(
  volume: IImageVolume,
  geometry: VolumeSliceGeometry
): SliceGrid {
  const { imageData } = volume;
  const { origin, xDirection, yDirection, zDirection, spacing } = geometry;
  const startIndex = snapToWholeIndex(
    transformWorldToIndexContinuous(imageData, origin) as Point3
  );
  const indexStep = (direction: Point3, distance: number): Point3 => {
    const after = transformWorldToIndexContinuous(
      imageData,
      stepAlong(origin, direction, distance)
    );

    return [
      after[0] - startIndex[0],
      after[1] - startIndex[1],
      after[2] - startIndex[2],
    ];
  };

  const columnStep = snapToWholeIndex(indexStep(xDirection, spacing[0]));
  const rowStep = snapToWholeIndex(indexStep(yDirection, spacing[1]));

  return {
    startIndex: snapStraightCutToSlice(startIndex, columnStep, rowStep),
    columnStep,
    rowStep,
    normalStep: indexStep(zDirection, 1),
  };
}

/**
 * Returns the distances from the slice plane, along the normal, at which the
 * vtk.js image reslice mapper samples a slab, for a pixel whose samples all
 * lie in the volume. The list starts with 0, the sample on the plane.
 *
 * The mapper steps by half the smallest voxel spacing. Its step counter grows
 * by one for each sample it takes, two per step, so the samples lie at odd
 * multiples of the step (1, 3, 5, ...) while the distance it counts grows by
 * one step only. When that distance passes half the thickness it takes a last
 * pair of samples at exactly half the thickness and stops. These are the
 * positions of vtk.js 36, reproduced here so that both paths show the same
 * picture. A slab no thicker than the smallest voxel spacing gives only the
 * sample on the plane.
 */
function getSlabSampleOffsets(
  volume: IImageVolume,
  thickness: number
): number[] {
  const offsets = [0];
  const halfThickness = thickness / 2;
  const step = Math.min(...volume.spacing) / 2;

  if (!(halfThickness > step) || !(step > 0)) {
    return offsets;
  }

  let sampleCount = 1;
  let distance = step;

  while (distance < halfThickness) {
    distance += step;

    const offset =
      distance > halfThickness ? halfThickness : sampleCount * step;

    offsets.push(-offset, offset);
    sampleCount += 2;
  }

  return offsets;
}

/**
 * Returns the index axis that the slab of a grid moves along, when the slab
 * of every pixel crosses the same slices of voxels: the normal moves along
 * that axis only, and the grid keeps one coordinate on it. That is so for a
 * cut whose rows and columns follow two volume axes of a volume whose axes
 * are at right angles. Returns -1 for any other grid.
 */
function getStraightSlabAxis(
  grid: SliceGrid,
  width: number,
  height: number
): number {
  const { normalStep, columnStep, rowStep } = grid;
  const axes = [0, 1, 2].filter(
    (axis) => Math.abs(normalStep[axis]) > STRAIGHT_SLAB_EPSILON
  );

  if (axes.length !== 1) {
    return -1;
  }

  const [axis] = axes;
  const drift =
    Math.abs(columnStep[axis]) * Math.max(0, width - 1) +
    Math.abs(rowStep[axis]) * Math.max(0, height - 1);

  return drift <= STRAIGHT_SLAB_EPSILON ? axis : -1;
}

/**
 * Returns the slab offsets of a straight cut (see getStraightSlabAxis), as
 * the shader of the vtk.js image reslice mapper (vtk.js 36,
 * getSlabSampleLoopLines) takes them for a pixel inside the volume. Every
 * such pixel takes the same samples, so one pass along the normal gives them.
 *
 * The shader starts with the sample on the plane and a counter of 1, and
 * steps by half the smallest voxel spacing. Each turn of its loop adds one
 * step to the distance it counts and tests a pair of positions, the counter
 * times the step on the negative side of the normal first, then on the
 * positive side, both with the counter of the start of the turn. A position
 * inside the volume is sampled and adds 1 to the counter; a position outside
 * is left out and adds nothing, so near a face of the volume the later
 * samples lie closer together than deep inside. When the counted distance
 * passes half the thickness, the last pair lies at exactly half the
 * thickness. The loop stops there, or once a position outside the volume has
 * been seen on both sides before that last pair. A position is inside when
 * its texture coordinate lies from 0 to 1, that is a voxel index from -0.5
 * to the size minus 0.5, both included, up to WHOLE_INDEX_EPSILON for the
 * rounding of the index.
 *
 * For a slab that stays inside the volume these are the offsets of
 * getSlabSampleOffsets, in the same order.
 */
function getStraightCutSlabOffsets(
  volume: IImageVolume,
  grid: SliceGrid,
  axis: number,
  thickness: number
): number[] {
  const offsets = [0];
  const halfThickness = thickness / 2;
  const step = Math.min(...volume.spacing) / 2;

  if (!(halfThickness > step) || !(step > 0)) {
    return offsets;
  }

  const start = grid.startIndex[axis];
  const indexPerMillimetre = grid.normalStep[axis];
  const lowest = -0.5 - WHOLE_INDEX_EPSILON;
  const highest = volume.dimensions[axis] - 0.5 + WHOLE_INDEX_EPSILON;
  const isInside = (offset: number) => {
    const coordinate = start + offset * indexPerMillimetre;

    return coordinate >= lowest && coordinate <= highest;
  };
  let sampleCount = 1;
  let distance = step;
  let negativeExited = false;
  let positiveExited = false;

  while (distance < halfThickness && !(negativeExited && positiveExited)) {
    distance += step;

    const atBoundary = distance > halfThickness;
    const offset = atBoundary ? halfThickness : sampleCount * step;

    if (isInside(-offset)) {
      offsets.push(-offset);
      sampleCount++;
    } else if (!atBoundary) {
      negativeExited = true;
    }

    if (isInside(offset)) {
      offsets.push(offset);
      sampleCount++;
    } else if (!atBoundary) {
      positiveExited = true;
    }
  }

  return offsets;
}

/**
 * Returns the range of layer offsets whose layer can hold a sample inside the
 * volume, for any pixel, or undefined when the grid has no plane. A layer is
 * the plane of the grid moved along the normal; its offset at a point is
 * found in voxel index space from the normal of the grid there. The range is
 * that of the eight corners of a box half a voxel larger than the volume on
 * each side, so a layer outside it lies at least half a voxel outside the
 * volume, which no rounding reaches.
 */
function getLayerReach(
  volume: IImageVolume,
  grid: SliceGrid
): LayerReach | undefined {
  const { startIndex, normalStep } = grid;
  const gridNormal = vec3.cross(
    [0, 0, 0] as unknown as vec3,
    grid.columnStep as unknown as vec3,
    grid.rowStep as unknown as vec3
  );
  const normalLevel = vec3.dot(normalStep as unknown as vec3, gridNormal);

  if (!(Math.abs(normalLevel) > 0) || !Number.isFinite(normalLevel)) {
    return;
  }

  const { dimensions } = volume;
  let low = Infinity;
  let high = -Infinity;

  for (let cornerIndex = 0; cornerIndex < 8; cornerIndex++) {
    const corner = [0, 1, 2].map((axis) =>
      cornerIndex & (1 << axis) ? dimensions[axis] : -1
    );
    const level =
      ((corner[0] - startIndex[0]) * gridNormal[0] +
        (corner[1] - startIndex[1]) * gridNormal[1] +
        (corner[2] - startIndex[2]) * gridNormal[2]) /
      normalLevel;

    low = Math.min(low, level);
    high = Math.max(high, level);
  }

  return { low, high };
}

/**
 * Returns the slab offsets of an oblique cut: those of getSlabSampleOffsets,
 * without the layers that cannot reach the volume for any pixel (see
 * getLayerReach), which would give no sample. So a slab far thicker than the
 * volume costs the layers that cut the volume only. Half the thickness is
 * first limited to the farthest reach plus two steps, so the list is never
 * made in proportion to an absurd thickness: up to there the list is that of
 * the full thickness, and the offsets that the limit changes or drops all lie
 * beyond the reach.
 */
function getObliqueSlabOffsets(
  volume: IImageVolume,
  grid: SliceGrid,
  thickness: number
): number[] {
  const reach = getLayerReach(volume, grid);

  if (!reach) {
    return getSlabSampleOffsets(volume, thickness);
  }

  const step = Math.min(...volume.spacing) / 2;
  const farthest = Math.max(-reach.low, reach.high, 0);
  const halfThickness = Math.min(thickness / 2, farthest + 2 * step);

  return getSlabSampleOffsets(volume, 2 * halfThickness).filter(
    (offset, index) =>
      index === 0 || (offset >= reach.low && offset <= reach.high)
  );
}

/**
 * Returns the range of layer offsets of a straight cut (see
 * getStraightSlabAxis) whose layer lies inside the volume, by the rule of
 * getStraightCutSlabOffsets: a voxel index on the slab axis from -0.5 to the
 * size minus 0.5, both included, up to WHOLE_INDEX_EPSILON.
 */
function getStraightLayerReach(
  volume: IImageVolume,
  grid: SliceGrid,
  axis: number
): LayerReach {
  const start = grid.startIndex[axis];
  const indexPerMillimetre = grid.normalStep[axis];
  const lowest = (-0.5 - WHOLE_INDEX_EPSILON - start) / indexPerMillimetre;
  const highest =
    (volume.dimensions[axis] - 0.5 + WHOLE_INDEX_EPSILON - start) /
    indexPerMillimetre;

  return {
    low: Math.min(lowest, highest),
    high: Math.max(lowest, highest),
  };
}

/** The most reaches that getEvenSlabReach keeps. */
const MAX_KEPT_SLAB_REACHES = 32;

/** The reaches of getEvenSlabReach, by smallest voxel spacing and thickness. */
const slabReaches = new Map<string, number>();

/**
 * The farthest distance from the plane that a slab with an even sample
 * spacing reaches: as far as the samples of the vtk.js image reslice mapper
 * reach for this volume and thickness (getSlabSampleOffsets), about the
 * thickness on each side, so the slab covers the slab of the GPU volume path.
 * The walk of the mapper takes the thickness divided by the smallest spacing
 * steps, so each reach is kept for the next band of a slab sampled in steps.
 */
function getEvenSlabReach(volume: IImageVolume, thickness: number): number {
  const key = `${Math.min(...volume.spacing)}:${thickness}`;
  const kept = slabReaches.get(key);

  if (kept !== undefined) {
    return kept;
  }

  const reach = getSlabSampleOffsets(volume, thickness).reduce(
    (farthest, offset) => Math.max(farthest, Math.abs(offset)),
    0
  );

  if (slabReaches.size >= MAX_KEPT_SLAB_REACHES) {
    slabReaches.clear();
  }

  slabReaches.set(key, reach);

  return reach;
}

/**
 * The distances from the plane of the even samples of a slab on one side,
 * before the volume leaves any out: the whole multiples of the spacing below
 * the reach of the mapper (getEvenSlabReach), then the reach itself, where
 * the mapper takes its farthest sample. A slab whose reach is 0 has none.
 */
function getEvenSlabDistances(
  volume: IImageVolume,
  thickness: number,
  sampleSpacing: number
): number[] {
  const reach = getEvenSlabReach(volume, thickness);

  if (!(sampleSpacing > 0) || !(reach > 0)) {
    return [];
  }

  const distances = [];

  for (
    let step = 1;
    step * sampleSpacing < reach - WHOLE_INDEX_EPSILON;
    step++
  ) {
    distances.push(step * sampleSpacing);
  }

  distances.push(reach);

  return distances;
}

/**
 * Returns the number of samples along the normal of a slab with an even
 * sample spacing in a volume deeper than the slab (getEvenSlabOffsets
 * without the layers that miss the volume): the sample on the plane and a
 * pair for each distance of getEvenSlabDistances.
 */
function getEvenSlabSampleCount(
  volume: IImageVolume,
  thickness: number,
  sampleSpacing: number
): number {
  return 1 + 2 * getEvenSlabDistances(volume, thickness, sampleSpacing).length;
}

/**
 * The sample spacing along the normal of a slab that steps by the voxels
 * (`VolumeSliceSlab.sampleSpacing`): the voxel spacing along the normal
 * (`spacingAlongNormal`), when its even samples are fewer than the samples of
 * the vtk.js image reslice mapper (`getSlabSampleOffsets`), else undefined,
 * for the positions of the mapper. The even samples reach as far as the
 * mapper's. A slab of a plane of the voxel grid then reads the voxels
 * themselves: the samples lie on voxel centres, one per voxel along the
 * normal, apart from the farthest pair. That holds also where the spacing
 * along the normal is the smallest spacing, where the mapper would take every
 * sample halfway between two voxels.
 */
function getVoxelStepSlabSpacing(
  volume: IImageVolume,
  thickness: number,
  spacingAlongNormal: number
): number | undefined {
  if (!(spacingAlongNormal > 0)) {
    return;
  }

  return getEvenSlabSampleCount(volume, thickness, spacingAlongNormal) <
    getSlabSampleOffsets(volume, thickness).length
    ? spacingAlongNormal
    : undefined;
}

/**
 * Returns the offsets of a slab whose samples lie evenly along the normal
 * (`VolumeSliceSlab.sampleSpacing`): 0, then the pairs -k and +k times the
 * spacing below the reach of the samples of the vtk.js mapper, then the pair
 * at that reach (getEvenSlabDistances). The mapper takes its samples half the
 * smallest voxel spacing apart at odd multiples, the smallest spacing apart
 * on each side, so with the voxel spacing along the normal these are fewer
 * by the ratio of the two spacings. A plane of a planar volume view sits on a
 * slice centre, so along an axis of the volume the multiples lie on voxel
 * centres, and the last pair takes the part of the next layer that the
 * mapper's farthest sample takes. A sample of the mapper between two voxel
 * centres lies between their values, so a nearest maximum or minimum of these
 * samples is the one of the mapper, and a linear maximum keeps each voxel
 * peak that the mapper misses by up to the share of its neighbour (a minimum
 * the other way round). A layer that lies outside the volume for
 * every pixel is left out, as sampleVolumeSlice leaves out a sample outside
 * the volume (straight cut: getStraightLayerReach; any other cut:
 * getLayerReach), so a slab thicker than the volume costs only the layers
 * that cut it.
 */
function getEvenSlabOffsets(
  volume: IImageVolume,
  grid: SliceGrid,
  axis: number,
  thickness: number,
  sampleSpacing: number
): number[] {
  const offsets = [0];
  const distances = getEvenSlabDistances(volume, thickness, sampleSpacing);

  if (!distances.length) {
    return offsets;
  }

  const layerReach =
    axis >= 0
      ? getStraightLayerReach(volume, grid, axis)
      : getLayerReach(volume, grid);
  const low = layerReach?.low ?? -Infinity;
  const high = layerReach?.high ?? Infinity;

  for (const distance of distances) {
    if (-distance < low && distance > high) {
      break;
    }

    if (-distance >= low) {
      offsets.push(-distance);
    }

    if (distance <= high) {
      offsets.push(distance);
    }
  }

  return offsets;
}

/**
 * Returns the offsets of the slab layers of a grid that are sampled: evenly
 * spaced ones for a slab with a sample spacing (getEvenSlabOffsets);
 * otherwise those of the reslice shader for a straight cut
 * (getStraightCutSlabOffsets), and the fixed offsets of a pixel deep inside
 * for any other cut, without the layers that miss the volume
 * (getObliqueSlabOffsets).
 */
function getSlabLayerOffsets(
  volume: IImageVolume,
  geometry: VolumeSliceGeometry,
  grid: SliceGrid,
  slab: VolumeSliceSlab
): number[] {
  const axis = getStraightSlabAxis(grid, geometry.width, geometry.height);

  if (slab.sampleSpacing !== undefined) {
    return getEvenSlabOffsets(
      volume,
      grid,
      axis,
      slab.thickness,
      slab.sampleSpacing
    );
  }

  if (axis >= 0) {
    return getStraightCutSlabOffsets(volume, grid, axis, slab.thickness);
  }

  return getObliqueSlabOffsets(volume, grid, slab.thickness);
}

/**
 * Returns whether every point of a grid lies on a voxel centre: a whole
 * start index and whole steps.
 */
function isOnVoxelCentres(grid: SliceGrid): boolean {
  return [grid.startIndex, grid.columnStep, grid.rowStep].every((vector) =>
    vector.every((value) => Number.isInteger(value))
  );
}

/**
 * Plans the sample of a slice: its grid, its slab layers, the array type of
 * its pixels and whether they are rounded (see sampleVolumeSlice).
 */
function planVolumeSlice(options: SampleVolumeSliceOptions): SlicePlan {
  const {
    volume,
    geometry,
    interpolationType = InterpolationType.NEAREST,
    slab,
    keepFractions = false,
  } = options;
  const VolumeArrayType = volume.voxelManager.getConstructor();
  const grid = getSliceGrid(volume, geometry);
  const slabType =
    slab && slab.thickness > 0
      ? mapBlendModeToSlabType(slab.blendMode)
      : undefined;
  const offsets =
    slabType === undefined
      ? [0]
      : getSlabLayerOffsets(volume, geometry, grid, slab);
  const integers = holdsIntegers(VolumeArrayType);
  const linear = interpolationType !== InterpolationType.NEAREST;
  const isSlab = offsets.length > 1;
  const mixes =
    (linear && (isSlab || !isOnVoxelCentres(grid))) ||
    (isSlab && slabType === SlabTypes.MEAN);
  const fractions = keepFractions && integers && mixes;

  return {
    grid,
    slabType,
    offsets,
    ArrayType: fractions ? Float32Array : VolumeArrayType,
    round: integers && !fractions && (isSlab || linear),
  };
}

/**
 * Returns the array type of the pixels that sampleVolumeSlice gives for these
 * options, without sampling: the array type of the volume, or Float32Array
 * for a sample of an integer volume that keeps its fractions (see
 * `keepFractions`).
 */
function getVolumeSliceArrayType(
  options: SampleVolumeSliceOptions
): SliceArrayType {
  return planVolumeSlice(options).ArrayType;
}

/**
 * Returns the number of voxel samples that sampleVolumeSlice takes for these
 * options, without sampling: the pixels of the geometry times the slab layers
 * that it samples, which leaves out the layers that miss the volume for every
 * pixel. A plain slice takes one sample per pixel.
 */
function getVolumeSliceSampleCount(options: SampleVolumeSliceOptions): number {
  const { width, height } = options.geometry;

  return width * height * planVolumeSlice(options).offsets.length;
}

/**
 * Returns whether values of the array type are whole numbers.
 */
function holdsIntegers(arrayType: unknown): boolean {
  return arrayType !== Float32Array && arrayType !== Float64Array;
}

/**
 * Returns the number of components of one voxel of a volume, 1 for a
 * scalar volume and 3 or 4 for a colour volume.
 */
function getNumberOfComponents(volume: IImageVolume): number {
  return Math.max(1, volume.voxelManager?.numberOfComponents ?? 1);
}

/**
 * Returns the lowest and the highest value of an array.
 */
function getValueRange(pixelData: PixelDataTypedArray): {
  min: number;
  max: number;
} {
  const fast = vectorRange(pixelData);
  if (fast) return fast;
  let min = Infinity;
  let max = -Infinity;

  for (let index = 0; index < pixelData.length; index++) {
    const value = pixelData[index];

    if (value < min) {
      min = value;
    }

    if (value > max) {
      max = value;
    }
  }

  return { min, max };
}

/**
 * Returns a mask of the pixels of a slice grid whose sample on the plane lies
 * outside the volume, by the rule of sampleVolumeGrid, or undefined when no
 * pixel does. Only a pixel whose first value on the plane is NaN can lie
 * outside, since sampleVolumeGrid writes NaN there, so only those pixels are
 * tested.
 */
function getOutsidePixels(
  volume: IImageVolume,
  grid: SliceGrid,
  startIndex: Point3,
  width: number,
  height: number,
  planeValues: Float64Array,
  numberOfComponents: number
): Uint8Array | undefined {
  const { columnStep, rowStep } = grid;
  let outside: Uint8Array | undefined;

  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const pixelIndex = row * width + column;
      const value = planeValues[pixelIndex * numberOfComponents];

      if (
        value === value ||
        isIndexInsideVolume(
          volume.dimensions,
          startIndex[0] + column * columnStep[0] + row * rowStep[0],
          startIndex[1] + column * columnStep[1] + row * rowStep[1],
          startIndex[2] + column * columnStep[2] + row * rowStep[2]
        )
      ) {
        continue;
      }

      outside ||= new Uint8Array(width * height);
      outside[pixelIndex] = 1;
    }
  }

  return outside;
}

/**
 * Keeps in combined, value by value, the larger of combined and layer. A NaN
 * in combined, a value without a sample yet, takes the value of the layer; a
 * NaN in the layer changes nothing.
 */
function combineMaximum(combined: Float64Array, layer: Float64Array): void {
  for (let index = 0; index < combined.length; index++) {
    const value = layer[index];
    const current = combined[index];

    if (value > current || current !== current) {
      combined[index] = value;
    }
  }
}

/**
 * Keeps in combined, value by value, the smaller of combined and layer, with
 * the NaN rules of combineMaximum.
 */
function combineMinimum(combined: Float64Array, layer: Float64Array): void {
  for (let index = 0; index < combined.length; index++) {
    const value = layer[index];
    const current = combined[index];

    if (value < current || current !== current) {
      combined[index] = value;
    }
  }
}

/**
 * Adds a layer to the sums, value by value. A NaN in the layer is not added
 * and counts as a missing sample of that value. The array of missing samples
 * is made at the first NaN, so a slab that lies inside a volume without NaN
 * voxels never makes one.
 *
 * @returns the array of missing samples, or undefined while there is none
 */
function addToSums(
  sums: Float64Array,
  layer: Float64Array,
  missing: Uint32Array | undefined
): Uint32Array | undefined {
  let counts = missing;

  for (let index = 0; index < sums.length; index++) {
    const value = layer[index];

    if (value === value) {
      sums[index] += value;
    } else {
      counts ||= new Uint32Array(sums.length);
      counts[index]++;
    }
  }

  return counts;
}

/**
 * Samples the slab around the slice plane and combines the samples of each
 * pixel with the slab type. A pixel whose sample on the plane lies outside the
 * volume gets the outside value. Any other sample outside the volume is left
 * out, as the vtk.js mapper does.
 *
 * A NaN voxel inside the volume is a sample without a value: it is left out
 * of the maximum, the minimum and the average, and a pixel whose samples are
 * all NaN is NaN, as in the plain slice. The vtk.js mapper combines the
 * samples with GLSL min, max and sum, whose result for a NaN operand the
 * GLSL specification leaves undefined, so there is no GPU picture to match.
 * sampleVolumeGrid marks a sample outside the volume with NaN too, so a NaN
 * on the plane is told apart by the position of the pixel.
 *
 * Each layer is sampled into one array of doubles and combined with a loop of
 * its own for the maximum, the minimum and the sum. The maximum and the
 * minimum keep NaN for a value that has no sample yet, so they need no count.
 * The average counts only the samples that are missing. A volume of several
 * components combines each component on its own.
 */
function sampleSlab(
  volume: IImageVolume,
  geometry: VolumeSliceGeometry,
  grid: SliceGrid,
  offsets: number[],
  slabType: SlabTypes,
  interpolationType: InterpolationType,
  pixelData: PixelDataTypedArray,
  outsideValue: number,
  round: boolean,
  numberOfComponents: number
): void {
  const { width, height } = geometry;
  const valueCount = width * height * numberOfComponents;
  const combined = new Float64Array(valueCount);
  const layer = new Float64Array(valueCount);
  const isSum = slabType === SlabTypes.MEAN || slabType === SlabTypes.SUM;
  const isMax = slabType === SlabTypes.MAX;
  const straightAxis = getStraightSlabAxis(grid, width, height);
  const sampleLayer = (offset: number, target: Float64Array): Point3 => {
    const startIndex = getSlabLayerStart(grid, offset, straightAxis);

    sampleVolumeGrid({
      volume,
      pixelData: target,
      width,
      height,
      startIndex,
      columnStep: grid.columnStep,
      rowStep: grid.rowStep,
      interpolationType,
      outsideValue: NaN,
      numberOfComponents,
    });

    return startIndex;
  };
  const planeValues = isSum ? layer : combined;
  const outside = getOutsidePixels(
    volume,
    grid,
    sampleLayer(offsets[0], planeValues),
    width,
    height,
    planeValues,
    numberOfComponents
  );
  let missing = isSum ? addToSums(combined, layer, undefined) : undefined;

  for (let offsetIndex = 1; offsetIndex < offsets.length; offsetIndex++) {
    sampleLayer(offsets[offsetIndex], layer);

    if (isSum) {
      missing = addToSums(combined, layer, missing);
    } else if (isMax) {
      combineMaximum(combined, layer);
    } else {
      combineMinimum(combined, layer);
    }
  }

  const layerCount = offsets.length;
  const divide = slabType === SlabTypes.MEAN;

  for (let index = 0; index < valueCount; index++) {
    const pixelIndex =
      numberOfComponents === 1 ? index : Math.floor(index / numberOfComponents);

    if (outside?.[pixelIndex] === 1) {
      pixelData[index] = outsideValue;
      continue;
    }

    let value = combined[index];

    if (isSum) {
      const count = missing ? layerCount - missing[index] : layerCount;

      value = count === 0 ? NaN : divide ? value / count : value;
    }

    pixelData[index] = round ? Math.round(value) : value;
  }
}

/**
 * The scratch arrays of the slab loops: one row of combined values, missing
 * samples and pixels outside the volume, the tables of the layers of a
 * straight slab (where each layer reads, and its two weights), and the voxel
 * indices of the layers of an oblique slab. They grow to the largest slab sampled and are kept, so a slab
 * of a size seen before makes no array. `slabFrames` holds the frames that one
 * slab reads while it runs, and is emptied after, so it keeps no volume.
 */
let slabRowValues = new Float64Array(0);
let slabRowMissing = new Uint32Array(0);
let slabRowOutside = new Uint8Array(0);
let slabRowSamples = new Float64Array(0);
let slabLayerReads = new Int32Array(0);
let slabLayerWeights = new Float64Array(0);
let slabLayerIndices = new Float64Array(0);
const slabFrames: PixelDataTypedArray[] = [];

/**
 * The scratch rows of a slab, at least `length` long: the combined values,
 * the missing samples and, for an oblique slab, the pixels whose plane lies
 * outside the volume and the samples of one layer.
 */
function getSlabRows(length: number): {
  values: Float64Array;
  missing: Uint32Array;
  outside: Uint8Array;
  samples: Float64Array;
} {
  if (slabRowValues.length < length) {
    slabRowValues = new Float64Array(length);
    slabRowMissing = new Uint32Array(length);
    slabRowOutside = new Uint8Array(length);
    slabRowSamples = new Float64Array(length);
  }

  return {
    values: slabRowValues,
    missing: slabRowMissing,
    outside: slabRowOutside,
    samples: slabRowSamples,
  };
}

/**
 * The scratch tables of the layers of a straight slab, two entries per
 * layer: where the layer reads its lower and its upper plane, and the weight
 * of its upper plane and of its lower plane.
 */
function getSlabLayerTables(layerCount: number): {
  reads: Int32Array;
  weights: Float64Array;
} {
  if (slabLayerReads.length < 2 * layerCount) {
    slabLayerReads = new Int32Array(2 * layerCount);
    slabLayerWeights = new Float64Array(2 * layerCount);
  }

  return { reads: slabLayerReads, weights: slabLayerWeights };
}

/** The scratch of the voxel indices of the layers, at least `length` long. */
function getSlabLayerIndices(length: number): Float64Array {
  if (slabLayerIndices.length < length) {
    slabLayerIndices = new Float64Array(length);
  }

  return slabLayerIndices;
}

/** How the layers of a slab type combine after the first. */
function getSlabCombine(slabType: SlabTypes): number {
  if (slabType === SlabTypes.MAX) {
    return COMBINE_MAXIMUM;
  }

  return slabType === SlabTypes.MIN ? COMBINE_MINIMUM : COMBINE_SUM;
}

/**
 * Combines one layer of a straight slab into a row of values: `count` voxels
 * read from `low` from `lowOffset` on, `offsetStep` apart, and, with a weight
 * above 0, mixed with the voxels of `high` from `highOffset` on as
 * `sampleVolumeGrid` mixes the two planes of a straight cut (`keep` is
 * 1 - weight). The first layer sets the values (a sum starts at 0 and counts
 * a NaN as missing); the others keep the larger, keep the smaller, or add,
 * with the NaN rules of `combineMaximum`, `combineMinimum` and `addToSums`.
 * One loop per case, so no call is made per voxel. It suits a slab whose
 * layers lie in other rows or frames than the row of values (a coronal or an
 * axial slab of an axial series): each layer reads its voxels one after the
 * other, while the row of values stays in the cache.
 */
function combineSlabRow(
  values: Float64Array,
  missing: Uint32Array,
  combine: number,
  first: boolean,
  low: PixelDataTypedArray,
  high: PixelDataTypedArray,
  lowOffset: number,
  highOffset: number,
  offsetStep: number,
  count: number,
  weight: number,
  keep: number
): void {
  let read = lowOffset;
  let readHigh = highOffset;

  if (weight > 0) {
    if (first && combine !== COMBINE_SUM) {
      for (let index = 0; index < count; index++) {
        values[index] = low[read] * keep + high[readHigh] * weight;
        read += offsetStep;
        readHigh += offsetStep;
      }
    } else if (first) {
      for (let index = 0; index < count; index++) {
        const value = low[read] * keep + high[readHigh] * weight;

        values[index] = value === value ? 0 + value : 0;
        missing[index] = value === value ? 0 : 1;
        read += offsetStep;
        readHigh += offsetStep;
      }
    } else if (combine === COMBINE_MAXIMUM) {
      for (let index = 0; index < count; index++) {
        const value = low[read] * keep + high[readHigh] * weight;
        const current = values[index];

        if (value > current || current !== current) {
          values[index] = value;
        }

        read += offsetStep;
        readHigh += offsetStep;
      }
    } else if (combine === COMBINE_MINIMUM) {
      for (let index = 0; index < count; index++) {
        const value = low[read] * keep + high[readHigh] * weight;
        const current = values[index];

        if (value < current || current !== current) {
          values[index] = value;
        }

        read += offsetStep;
        readHigh += offsetStep;
      }
    } else {
      for (let index = 0; index < count; index++) {
        const value = low[read] * keep + high[readHigh] * weight;

        if (value === value) {
          values[index] += value;
        } else {
          missing[index]++;
        }

        read += offsetStep;
        readHigh += offsetStep;
      }
    }

    return;
  }

  if (first && combine !== COMBINE_SUM) {
    for (let index = 0; index < count; index++) {
      values[index] = low[read];
      read += offsetStep;
    }
  } else if (first) {
    for (let index = 0; index < count; index++) {
      const value = low[read];

      values[index] = value === value ? 0 + value : 0;
      missing[index] = value === value ? 0 : 1;
      read += offsetStep;
    }
  } else if (combine === COMBINE_MAXIMUM) {
    for (let index = 0; index < count; index++) {
      const value = low[read];
      const current = values[index];

      if (value > current || current !== current) {
        values[index] = value;
      }

      read += offsetStep;
    }
  } else if (combine === COMBINE_MINIMUM) {
    for (let index = 0; index < count; index++) {
      const value = low[read];
      const current = values[index];

      if (value < current || current !== current) {
        values[index] = value;
      }

      read += offsetStep;
    }
  } else {
    for (let index = 0; index < count; index++) {
      const value = low[read];

      if (value === value) {
        values[index] += value;
      } else {
        missing[index]++;
      }

      read += offsetStep;
    }
  }
}

/**
 * Combines one layer after the first of a straight slab into a row of values,
 * as `combineSlabRow` does, for frames of whole numbers (no NaN, no negative
 * zero): the larger and the smaller value with `Math.max` and `Math.min`,
 * which compile to code without a branch (see `combineSlabPixelRun`), and a
 * sum with no test for a missing sample, which such frames never have. The
 * values are those of `combineSlabRow`.
 */
function combineSlabRowOfIntegers(
  values: Float64Array,
  combine: number,
  low: PixelDataTypedArray,
  high: PixelDataTypedArray,
  lowOffset: number,
  highOffset: number,
  offsetStep: number,
  count: number,
  weight: number,
  keep: number
): void {
  let read = lowOffset;
  let readHigh = highOffset;

  if (weight > 0) {
    if (combine === COMBINE_MAXIMUM) {
      for (let index = 0; index < count; index++) {
        values[index] = Math.max(
          values[index],
          low[read] * keep + high[readHigh] * weight
        );
        read += offsetStep;
        readHigh += offsetStep;
      }
    } else if (combine === COMBINE_MINIMUM) {
      for (let index = 0; index < count; index++) {
        values[index] = Math.min(
          values[index],
          low[read] * keep + high[readHigh] * weight
        );
        read += offsetStep;
        readHigh += offsetStep;
      }
    } else {
      for (let index = 0; index < count; index++) {
        values[index] += low[read] * keep + high[readHigh] * weight;
        read += offsetStep;
        readHigh += offsetStep;
      }
    }

    return;
  }

  if (combine === COMBINE_MAXIMUM) {
    for (let index = 0; index < count; index++) {
      values[index] = Math.max(values[index], low[read]);
      read += offsetStep;
    }
  } else if (combine === COMBINE_MINIMUM) {
    for (let index = 0; index < count; index++) {
      values[index] = Math.min(values[index], low[read]);
      read += offsetStep;
    }
  } else {
    for (let index = 0; index < count; index++) {
      values[index] += low[read];
      read += offsetStep;
    }
  }
}

/** Combine four whole layers with one read and write of the scratch row. */
function combineFourLayers(
  values: Float64Array,
  combine: number,
  count: number,
  step: number,
  a: PixelDataTypedArray,
  b: PixelDataTypedArray,
  c: PixelDataTypedArray,
  d: PixelDataTypedArray,
  fromA: number,
  fromB: number,
  fromC: number,
  fromD: number
): void {
  if (combine === COMBINE_MAXIMUM) {
    for (let x = 0, i = 0; x < count; x++, i += step) {
      values[x] = Math.max(
        values[x],
        a[fromA + i],
        b[fromB + i],
        c[fromC + i],
        d[fromD + i]
      );
    }
  } else if (combine === COMBINE_MINIMUM) {
    for (let x = 0, i = 0; x < count; x++, i += step) {
      values[x] = Math.min(
        values[x],
        a[fromA + i],
        b[fromB + i],
        c[fromC + i],
        d[fromD + i]
      );
    }
  } else {
    for (let x = 0, i = 0; x < count; x++, i += step) {
      values[x] =
        values[x] + a[fromA + i] + b[fromB + i] + c[fromC + i] + d[fromD + i];
    }
  }
}

/**
 * Combines every layer of a straight slab for `count` pixels of one row of
 * values, pixel by pixel, when the layers of a pixel lie next to each other
 * in one row of one frame (a sagittal slab of an axial series): pixel
 * `index` reads `frame` from `offset + index * offsetStep`, each layer at its
 * place in the row (`reads`, the lower and the upper plane) with its weights
 * (`weights`, upper then lower), as `combineSlabRow` reads it. So the voxels
 * of a pixel are read together, from one or two lines of the cache, as the
 * benchmark prototype read them. The values and the missing samples of the
 * row are written as `combineSlabRow` leaves them.
 */
function combineSlabPixels(
  values: Float64Array,
  missing: Uint32Array,
  combine: number,
  frame: PixelDataTypedArray,
  offset: number,
  offsetStep: number,
  count: number,
  reads: Int32Array,
  weights: Float64Array,
  layerCount: number
): void {
  let base = offset;

  for (let index = 0; index < count; index++) {
    const firstWeight = weights[0];
    let combined =
      firstWeight > 0
        ? frame[base + reads[0]] * weights[1] +
          frame[base + reads[1]] * firstWeight
        : frame[base + reads[0]];
    let missed = 0;

    if (combine === COMBINE_MAXIMUM) {
      for (let layer = 1; layer < layerCount; layer++) {
        const weight = weights[2 * layer];
        const value =
          weight > 0
            ? frame[base + reads[2 * layer]] * weights[2 * layer + 1] +
              frame[base + reads[2 * layer + 1]] * weight
            : frame[base + reads[2 * layer]];

        if (value > combined || combined !== combined) {
          combined = value;
        }
      }
    } else if (combine === COMBINE_MINIMUM) {
      for (let layer = 1; layer < layerCount; layer++) {
        const weight = weights[2 * layer];
        const value =
          weight > 0
            ? frame[base + reads[2 * layer]] * weights[2 * layer + 1] +
              frame[base + reads[2 * layer + 1]] * weight
            : frame[base + reads[2 * layer]];

        if (value < combined || combined !== combined) {
          combined = value;
        }
      }
    } else {
      missed = combined === combined ? 0 : 1;
      combined = combined === combined ? 0 + combined : 0;

      for (let layer = 1; layer < layerCount; layer++) {
        const weight = weights[2 * layer];
        const value =
          weight > 0
            ? frame[base + reads[2 * layer]] * weights[2 * layer + 1] +
              frame[base + reads[2 * layer + 1]] * weight
            : frame[base + reads[2 * layer]];

        if (value === value) {
          combined += value;
        } else {
          missed++;
        }
      }
    }

    values[index] = combined;
    missing[index] = missed;
    base += offsetStep;
  }
}

/**
 * Starts the values of `count` pixels of one row of a straight slab whose
 * layers lie next to each other in the row of a frame (`combineSlabPixels`),
 * for frames of whole numbers (no NaN, no negative zero): the maximum, the
 * minimum or the sum of the run of planes on voxel centres from `runFirst` to
 * `runLast` of each pixel, read as one loop over neighbour voxels, as the
 * benchmark prototype read them. `Math.max` and `Math.min` compile to code
 * without a branch: a comparison that branches on the values of a CT
 * mispredicts so often that it costs more than the reads (measured in
 * Chromium on a 10 mm sagittal slab of a 512 x 512 x 600 CT: 28 ms with the
 * branch, 8 ms without). The maximum and the minimum of a set of whole
 * numbers do not depend on the order, and a sum of whole numbers is exact in
 * any order, so these are the values of `combineSlabPixels` before its mixed
 * layers, which the caller adds after, in their order
 * (`combineSlabRowOfIntegers`): a loop that mixes the whole numbers of the
 * run with fractions compiles to slower code. No sample is missing.
 */
function combineSlabPixelRun(
  values: Float64Array,
  missing: Uint32Array,
  combine: number,
  frame: PixelDataTypedArray,
  offset: number,
  offsetStep: number,
  count: number,
  runFirst: number,
  runLast: number
): void {
  let base = offset;

  if (combine === COMBINE_MAXIMUM) {
    for (let index = 0; index < count; index++) {
      const end = base + runLast;
      let run = frame[base + runFirst];

      let read = base + runFirst + 1;
      for (; read + 7 <= end; read += 8) {
        run = Math.max(
          run,
          frame[read],
          frame[read + 1],
          frame[read + 2],
          frame[read + 3],
          frame[read + 4],
          frame[read + 5],
          frame[read + 6],
          frame[read + 7]
        );
      }
      for (; read <= end; read++) {
        run = Math.max(run, frame[read]);
      }

      values[index] = run;
      base += offsetStep;
    }
  } else if (combine === COMBINE_MINIMUM) {
    for (let index = 0; index < count; index++) {
      const end = base + runLast;
      let run = frame[base + runFirst];

      let read = base + runFirst + 1;
      for (; read + 7 <= end; read += 8) {
        run = Math.min(
          run,
          frame[read],
          frame[read + 1],
          frame[read + 2],
          frame[read + 3],
          frame[read + 4],
          frame[read + 5],
          frame[read + 6],
          frame[read + 7]
        );
      }
      for (; read <= end; read++) {
        run = Math.min(run, frame[read]);
      }

      values[index] = run;
      base += offsetStep;
    }
  } else {
    for (let index = 0; index < count; index++) {
      const end = base + runLast;
      let run = frame[base + runFirst];

      for (let read = base + runFirst + 1; read <= end; read++) {
        run += frame[read];
      }

      values[index] = run;
      base += offsetStep;
    }
  }

  missing.fill(0, 0, count);
}

/**
 * The run of planes on voxel centres that a straight slab whose layers lie
 * next to each other in a row of a frame starts with, for
 * `combineSlabPixelRun`, for frames of whole numbers: the first and the
 * last place of the run in the row and the first layer after it, when the
 * layers before `firstMixed` take one plane each with no mix, those planes
 * are each a neighbour of the next, with no plane twice, and every layer
 * after them mixes two planes. Undefined otherwise, for `combineSlabPixels`.
 * The places are whole numbers held as such (no start at an infinity), so the
 * loop of the run indexes its frame with integers.
 */
function getSlabPixelRun(
  reads: Int32Array,
  weights: Float64Array,
  layerCount: number
): { runFirst: number; runLast: number; firstMixed: number } | undefined {
  let firstMixed = 0;
  let runFirst = reads[0];
  let runLast = reads[0];

  while (firstMixed < layerCount && weights[2 * firstMixed] === 0) {
    runFirst = Math.min(runFirst, reads[2 * firstMixed]);
    runLast = Math.max(runLast, reads[2 * firstMixed]);
    firstMixed++;
  }

  for (let layer = firstMixed; layer < layerCount; layer++) {
    if (!(weights[2 * layer] > 0)) {
      return;
    }
  }

  if (firstMixed === 0 || runLast - runFirst + 1 !== firstMixed) {
    return;
  }

  for (let layer = 1; layer < firstMixed; layer++) {
    for (let other = 0; other < layer; other++) {
      if (reads[2 * layer] === reads[2 * other]) {
        return;
      }
    }
  }

  return { runFirst, runLast, firstMixed };
}

/**
 * The axes of a grid whose slab a gather can read (`gatherStraightSlab`): the
 * grid steps by whole voxels along two axes of the volume, its columns along
 * `columnAxis` and its rows along `rowAxis`, starts on a voxel of each, and
 * its normal follows the third axis, `fixedAxis` (`getStraightSlabAxis`).
 * Undefined for any other grid.
 */
function getStraightSlabAxes(
  grid: SliceGrid,
  width: number,
  height: number
): { columnAxis: number; rowAxis: number; fixedAxis: number } | undefined {
  const { startIndex, columnStep, rowStep } = grid;
  const columnAxis = getWholeStepAxis(columnStep);
  const rowAxis = getWholeStepAxis(rowStep);

  if (
    columnAxis === undefined ||
    rowAxis === undefined ||
    columnAxis === rowAxis ||
    !Number.isInteger(startIndex[columnAxis]) ||
    !Number.isInteger(startIndex[rowAxis])
  ) {
    return;
  }

  const fixedAxis = 3 - columnAxis - rowAxis;

  return getStraightSlabAxis(grid, width, height) === fixedAxis
    ? { columnAxis, rowAxis, fixedAxis }
    : undefined;
}

/**
 * Samples the slab of a straight cut from the arrays of the frames: the grid
 * steps by whole voxels along two axes of the volume and starts on a voxel of
 * each, the normal follows the third axis (`getStraightSlabAxes`), so every
 * layer of the slab is a plane of the voxel grid, or the mix of the two planes
 * around it, which a gather reads (`gatherVolumeSlice`). The slab is the
 * maximum, the minimum or the mean of those gathered planes, built one row of
 * the slice at a time in tight loops over the typed arrays: pixel by pixel
 * when the layers of a pixel lie next to each other in a row of a frame
 * (`combineSlabPixels`), layer by layer otherwise (`combineSlabRow`). No call
 * is made per voxel and no array beyond the kept scratch.
 *
 * It gives the values of the layer-by-layer loop (`sampleSlab`) bit for bit:
 * each layer starts where that loop starts it (`getSlabLayerStart`), is read
 * as `sampleVolumeGrid` reads a straight cut, and is combined in the same
 * order with the same NaN rules; a layer outside the volume along the normal
 * gives nothing, and a
 * pixel whose plane lies outside the volume gets the outside value. Returns
 * false, with the pixels not all written, for any other slice: a grid that is
 * not such a cut, a layer whose start leaves the voxels of the plane, a
 * volume of several components, or a frame held in no array. The places and
 * steps that the loops index the frames with are held as integers (`| 0`, of
 * whole numbers): the grid holds them as floating point numbers, and a loop
 * that indexes a typed array with one runs at half the speed.
 */
function gatherStraightSlab(
  volume: IImageVolume,
  geometry: VolumeSliceGeometry,
  plan: SlicePlan,
  interpolationType: InterpolationType,
  pixelData: PixelDataTypedArray,
  outsideValue: number
): boolean {
  const { grid, offsets, slabType, round } = plan;
  const { startIndex, columnStep, rowStep } = grid;
  const { width, height } = geometry;
  const axes = getStraightSlabAxes(grid, width, height);

  if (getNumberOfComponents(volume) !== 1 || !axes) {
    return false;
  }

  const { columnAxis, rowAxis, fixedAxis } = axes;
  const { dimensions } = volume;
  const [columns] = dimensions;
  const fixedLast = dimensions[fixedAxis] - 1;
  const fixedStride = fixedAxis === 0 ? 1 : columns;
  const useNearest = interpolationType === InterpolationType.NEAREST;
  const { reads, weights } = getSlabLayerTables(offsets.length);
  let usedLayers = 0;
  let planeInside = false;
  let lowestPlane = Infinity;
  let highestPlane = -Infinity;

  for (let layer = 0; layer < offsets.length; layer++) {
    const layerStart = getSlabLayerStart(grid, offsets[layer], fixedAxis);

    if (
      layerStart[columnAxis] !== startIndex[columnAxis] ||
      layerStart[rowAxis] !== startIndex[rowAxis]
    ) {
      return false;
    }

    const coordinate = layerStart[fixedAxis];

    if (
      !(coordinate >= -0.5 - SOURCE_SLICE_INDEX_TOLERANCE) ||
      !(coordinate <= fixedLast + 0.5 + SOURCE_SLICE_INDEX_TOLERANCE)
    ) {
      continue;
    }

    const clamped =
      coordinate < 0 ? 0 : coordinate > fixedLast ? fixedLast : coordinate;
    const lower = useNearest
      ? Math.floor(clamped + 0.5 - NEAREST_VOXEL_TIE_EPSILON)
      : Math.floor(clamped);
    const upper = lower < fixedLast ? lower + 1 : fixedLast;
    const weight = useNearest ? 0 : clamped - lower;

    planeInside ||= layer === 0;
    reads[2 * usedLayers] = fixedAxis === 2 ? lower : lower * fixedStride;
    reads[2 * usedLayers + 1] = fixedAxis === 2 ? upper : upper * fixedStride;
    weights[2 * usedLayers] = weight;
    weights[2 * usedLayers + 1] = 1 - weight;
    lowestPlane = lower < lowestPlane ? lower : lowestPlane;
    highestPlane = upper > highestPlane ? upper : highestPlane;
    usedLayers++;
  }

  const columnSpan = getWholeSpan(
    startIndex[columnAxis],
    columnStep[columnAxis],
    dimensions[columnAxis] - 1,
    width
  );
  const rowSpan = getWholeSpan(
    startIndex[rowAxis],
    rowStep[rowAxis],
    dimensions[rowAxis] - 1,
    height
  );

  if (
    !planeInside ||
    columnSpan.first > columnSpan.last ||
    rowSpan.first > rowSpan.last
  ) {
    pixelData.fill(outsideValue);

    return true;
  }

  const innerIsColumn = columnAxis !== 2;
  const innerAxis = innerIsColumn ? columnAxis : rowAxis;
  const outerAxis = innerIsColumn ? rowAxis : columnAxis;
  const innerSpan = innerIsColumn ? columnSpan : rowSpan;
  const outerSpan = innerIsColumn ? rowSpan : columnSpan;
  const innerStep = innerIsColumn ? columnStep[columnAxis] : rowStep[rowAxis];
  const outerStep = innerIsColumn ? rowStep[rowAxis] : columnStep[columnAxis];
  const innerOffsetStep =
    (innerAxis === 0 ? innerStep : innerStep * columns) | 0;
  const innerOutputStride = innerIsColumn ? 1 : width;
  const outerOutputStride = innerIsColumn ? width : 1;
  const innerCount = innerSpan.last - innerSpan.first + 1;
  const innerCoordinate = startIndex[innerAxis] + innerSpan.first * innerStep;
  const innerOffset =
    (innerAxis === 0 ? innerCoordinate : innerCoordinate * columns) | 0;
  const outerFirst = startIndex[outerAxis] + outerSpan.first * outerStep;
  const outerLast = startIndex[outerAxis] + outerSpan.last * outerStep;
  const firstFrame =
    (fixedAxis === 2 ? lowestPlane : Math.min(outerFirst, outerLast)) | 0;
  const lastFrame =
    (fixedAxis === 2 ? highestPlane : Math.max(outerFirst, outerLast)) | 0;
  const frames = slabFrames;

  if (!getReadableFrames(volume, firstFrame, lastFrame, frames)) {
    frames.length = 0;

    return false;
  }

  if (
    columnSpan.first > 0 ||
    columnSpan.last < width - 1 ||
    rowSpan.first > 0 ||
    rowSpan.last < height - 1
  ) {
    pixelData.fill(outsideValue);
  }

  const combine = getSlabCombine(slabType);
  const isSum = combine === COMBINE_SUM;
  const divide = slabType === SlabTypes.MEAN;
  const integers = frames.every((frame) => holdsIntegers(frame.constructor));
  const reducer =
    integers &&
    !isSum &&
    fixedAxis !== 0 &&
    innerAxis === 0 &&
    innerOffsetStep === 1
      ? createLayerReducer(
          frames,
          firstFrame,
          reads,
          weights,
          usedLayers,
          innerCount,
          fixedAxis === 2,
          combine === COMBINE_MAXIMUM
        )
      : undefined;
  // Combine adjacent rows only when both the source and destination
  // advance contiguously. Other orientations keep their original strides.
  const batch =
    reducer &&
    fixedAxis === 2 &&
    innerCount === columns &&
    innerCount === width &&
    innerOutputStride === 1 &&
    outerStep === 1
      ? reducer.maxRows
      : 1;
  const { values, missing } = getSlabRows(innerCount * batch);
  const run =
    fixedAxis === 0 && integers
      ? getSlabPixelRun(reads, weights, usedLayers)
      : undefined;

  for (let outer = outerSpan.first; outer <= outerSpan.last; outer += batch) {
    const size = innerCount * Math.min(batch, outerSpan.last - outer + 1);
    const outerCoordinate = (startIndex[outerAxis] + outer * outerStep) | 0;

    if (run) {
      const frame = frames[outerCoordinate - firstFrame];

      combineSlabPixelRun(
        values,
        missing,
        combine,
        frame,
        innerOffset,
        innerOffsetStep,
        size,
        run.runFirst,
        run.runLast
      );

      for (let layer = run.firstMixed; layer < usedLayers; layer++) {
        combineSlabRowOfIntegers(
          values,
          combine,
          frame,
          frame,
          innerOffset + reads[2 * layer],
          innerOffset + reads[2 * layer + 1],
          innerOffsetStep,
          size,
          weights[2 * layer],
          weights[2 * layer + 1]
        );
      }
    } else if (fixedAxis === 0) {
      combineSlabPixels(
        values,
        missing,
        combine,
        frames[outerCoordinate - firstFrame],
        innerOffset,
        innerOffsetStep,
        size,
        reads,
        weights,
        usedLayers
      );
    } else {
      if (reducer) {
        const base =
          innerOffset + (fixedAxis === 2 ? outerCoordinate * columns : 0);
        const reduced = reducer.reduce(outerCoordinate, base, size);
        if (reducer.layers === usedLayers && innerOutputStride === 1) {
          pixelData.set(reduced, outer * outerOutputStride + innerSpan.first);
          continue;
        }
        values.set(reduced);
      }
      for (let layer = reducer?.layers ?? 0; layer < usedLayers; layer++) {
        const lowRead = reads[2 * layer];
        const highRead = reads[2 * layer + 1];
        const offset =
          fixedAxis === 1
            ? innerOffset
            : innerAxis === 0
              ? outerCoordinate * columns + innerOffset
              : innerOffset + outerCoordinate;
        const low =
          frames[(fixedAxis === 2 ? lowRead : outerCoordinate) - firstFrame];
        const high =
          frames[(fixedAxis === 2 ? highRead : outerCoordinate) - firstFrame];
        const lowOffset = fixedAxis === 2 ? offset : offset + lowRead;
        const highOffset = fixedAxis === 2 ? offset : offset + highRead;

        if (
          integers &&
          layer > 0 &&
          layer + 3 < usedLayers &&
          weights[2 * layer] === 0 &&
          weights[2 * layer + 2] === 0 &&
          weights[2 * layer + 4] === 0 &&
          weights[2 * layer + 6] === 0
        ) {
          const b = reads[2 * layer + 2];
          const c = reads[2 * layer + 4];
          const d = reads[2 * layer + 6];
          const acrossFrames = fixedAxis === 2;
          combineFourLayers(
            values,
            combine,
            size,
            innerOffsetStep,
            low,
            acrossFrames ? frames[b - firstFrame] : low,
            acrossFrames ? frames[c - firstFrame] : low,
            acrossFrames ? frames[d - firstFrame] : low,
            lowOffset,
            acrossFrames ? offset : offset + b,
            acrossFrames ? offset : offset + c,
            acrossFrames ? offset : offset + d
          );
          layer += 3;
          continue;
        }

        if (integers && layer > 0) {
          combineSlabRowOfIntegers(
            values,
            combine,
            low,
            high,
            lowOffset,
            highOffset,
            innerOffsetStep,
            size,
            weights[2 * layer],
            weights[2 * layer + 1]
          );
        } else {
          combineSlabRow(
            values,
            missing,
            combine,
            layer === 0,
            low,
            high,
            lowOffset,
            highOffset,
            innerOffsetStep,
            size,
            weights[2 * layer],
            weights[2 * layer + 1]
          );
        }
      }
    }

    writeSlabRow(
      pixelData,
      outer * outerOutputStride + innerSpan.first * innerOutputStride,
      innerOutputStride,
      size,
      values,
      missing,
      undefined,
      outsideValue,
      isSum,
      divide,
      usedLayers,
      round
    );
  }

  frames.length = 0;

  return true;
}

// The general row sampler also handles grids that cross frames within a row.
type ObliqueSlabRows = {
  frames: PixelDataTypedArray[];
  firstFrame: number;
  columns: number;
  rows: number;
  slices: number;
  stepI: number;
  stepJ: number;
  stepK: number;
  useNearest: boolean;
};

/**
 * Samples one layer of an oblique slab along one row of `width` pixels into
 * `samples`, from the voxel index (i, j, k) of its first pixel, moving by the
 * column step of the grid once per pixel as `sampleVolumeGrid` does. A
 * sample is taken where `isIndexInsideVolume` accepts its index, NaN
 * elsewhere: the nearest voxel or the trilinear mix of the eight voxels
 * around it, with the clamping, the weights and the order of
 * `sampleCheckedPoint`. The samples are combined by a loop of their own
 * (`combineSlabSamples`): a loop that only samples compiles to faster code
 * than one that also combines, or one that skips the voxels of a weight of
 * 0, both measured. One call per row of a layer, so no call is made per voxel and
 * the loop is compiled as a whole.
 */
function sampleObliqueRow(
  slab: ObliqueSlabRows,
  startI: number,
  startJ: number,
  startK: number,
  width: number,
  samples: Float64Array
): void {
  const {
    frames,
    firstFrame,
    columns,
    rows,
    slices,
    stepI,
    stepJ,
    stepK,
    useNearest,
  } = slab;
  const lowerBound = -0.5 - SOURCE_SLICE_INDEX_TOLERANCE;
  const highI = columns - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE;
  const highJ = rows - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE;
  const highK = slices - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE;
  const lastI = columns - 1;
  const lastJ = rows - 1;
  const lastK = slices - 1;
  let i = startI;
  let j = startJ;
  let k = startK;

  for (let column = 0; column < width; column++) {
    let value = NaN;

    if (
      i >= lowerBound &&
      i <= highI &&
      j >= lowerBound &&
      j <= highJ &&
      k >= lowerBound &&
      k <= highK
    ) {
      const clampedI = i < 0 ? 0 : i > lastI ? lastI : i;
      const clampedJ = j < 0 ? 0 : j > lastJ ? lastJ : j;
      const clampedK = k < 0 ? 0 : k > lastK ? lastK : k;

      if (useNearest) {
        value =
          frames[
            Math.floor(clampedK + 0.5 - NEAREST_VOXEL_TIE_EPSILON) - firstFrame
          ][
            Math.floor(clampedJ + 0.5 - NEAREST_VOXEL_TIE_EPSILON) * columns +
              Math.floor(clampedI + 0.5 - NEAREST_VOXEL_TIE_EPSILON)
          ];
      } else {
        const i0 = Math.floor(clampedI);
        const j0 = Math.floor(clampedJ);
        const k0 = Math.floor(clampedK);
        const i1 = i0 < lastI ? i0 + 1 : lastI;
        const row0 = j0 * columns;
        const row1 = (j0 < lastJ ? j0 + 1 : lastJ) * columns;
        const lower = frames[k0 - firstFrame];
        const upper = frames[(k0 < lastK ? k0 + 1 : lastK) - firstFrame];
        const di = clampedI - i0;
        const dj = clampedJ - j0;
        const dk = clampedK - k0;
        const oneMinusDi = 1 - di;
        const oneMinusDj = 1 - dj;
        const c00 = lower[row0 + i0] * oneMinusDi + lower[row0 + i1] * di;
        const c10 = lower[row1 + i0] * oneMinusDi + lower[row1 + i1] * di;
        const c01 = upper[row0 + i0] * oneMinusDi + upper[row0 + i1] * di;
        const c11 = upper[row1 + i0] * oneMinusDi + upper[row1 + i1] * di;
        const c0 = c00 * oneMinusDj + c10 * dj;
        const c1 = c01 * oneMinusDj + c11 * dj;

        value = c0 * (1 - dk) + c1 * dk;
      }
    }

    samples[column] = value;
    i += stepI;
    j += stepJ;
    k += stepK;
  }
}

/**
 * Combines a row of samples of one layer after the first into a row of
 * values: keeps the larger, keeps the smaller, or adds, value by value, with
 * the NaN rules of `combineMaximum`, `combineMinimum` and `addToSums`.
 */
function combineSlabSamples(
  values: Float64Array,
  missing: Uint32Array,
  samples: Float64Array,
  count: number,
  combine: number
): void {
  if (combine === COMBINE_MAXIMUM) {
    for (let index = 0; index < count; index++) {
      const value = samples[index];
      const current = values[index];

      if (value > current || current !== current) {
        values[index] = value;
      }
    }
  } else if (combine === COMBINE_MINIMUM) {
    for (let index = 0; index < count; index++) {
      const value = samples[index];
      const current = values[index];

      if (value < current || current !== current) {
        values[index] = value;
      }
    }
  } else {
    for (let index = 0; index < count; index++) {
      const value = samples[index];

      if (value === value) {
        values[index] += value;
      } else {
        missing[index]++;
      }
    }
  }
}

/**
 * Prepares the row of values of a slab after its first layer
 * (`sampleObliqueRow` with `first`): marks in `outside` each pixel whose
 * sample on the plane is NaN and whose index on the plane lies outside the
 * volume (`isIndexInsideVolume`, at the index that `getOutsidePixels`
 * computes), and, for a sum, turns the samples into sums that start at 0 with
 * a NaN counted as missing.
 */
function startSlabRow(
  dimensions: Point3,
  plane: Point3,
  columnStep: Point3,
  rowStep: Point3,
  row: number,
  width: number,
  isSum: boolean,
  values: Float64Array,
  missing: Uint32Array,
  outside: Uint8Array
): void {
  for (let column = 0; column < width; column++) {
    const value = values[column];

    outside[column] =
      value !== value &&
      !isIndexInsideVolume(
        dimensions,
        plane[0] + column * columnStep[0] + row * rowStep[0],
        plane[1] + column * columnStep[1] + row * rowStep[1],
        plane[2] + column * columnStep[2] + row * rowStep[2]
      )
        ? 1
        : 0;

    if (isSum) {
      values[column] = value === value ? 0 + value : 0;
      missing[column] = value === value ? 0 : 1;
    }
  }
}

/**
 * Writes `count` combined values of a slab into the pixels, from
 * `pixelIndex` on, `stride` apart: the outside value for a pixel marked in
 * `outside` (when given), else the value, the mean or the sum of the
 * samples that are not missing for a sum (`layerCount` samples per pixel,
 * NaN when every one is missing), rounded when `round` is set.
 */
function writeSlabRow(
  pixelData: PixelDataTypedArray,
  pixelIndex: number,
  stride: number,
  count: number,
  values: Float64Array,
  missing: Uint32Array | undefined,
  outside: Uint8Array | undefined,
  outsideValue: number,
  isSum: boolean,
  divide: boolean,
  layerCount: number,
  round: boolean
): void {
  let index = pixelIndex;

  for (let column = 0; column < count; column++) {
    if (outside && outside[column]) {
      pixelData[index] = outsideValue;
      index += stride;
      continue;
    }

    let value = values[column];

    if (isSum) {
      const samples = missing ? layerCount - missing[column] : layerCount;

      value = samples === 0 ? NaN : divide ? value / samples : value;
    }

    pixelData[index] = round ? Math.round(value) : value;
    index += stride;
  }
}

/**
 * Combine all layers of one row before moving to the next. A row parallel
 * to the source frames needs only one frame pair per layer. If the column
 * coordinates also repeat, reuse their interpolation weights across the
 * whole cut, optionally projecting integer layers in SIMD.
 *
 * Every layer starts where sampleSlab starts it. Advance by repeated
 * additions, just like sampleVolumeGrid. A point outside the centre plane
 * retains the outside value even if another layer contains a sample.
 * Defer multi-component data, voxel readers and whole-pixel gathers to
 * their own samplers.
 */
function sampleObliqueSlab(
  volume: IImageVolume,
  geometry: VolumeSliceGeometry,
  plan: SlicePlan,
  interpolationType: InterpolationType,
  pixelData: PixelDataTypedArray,
  outsideValue: number
): boolean {
  const { grid, offsets, slabType, round } = plan;
  const { startIndex, columnStep, rowStep, normalStep } = grid;
  const { width, height } = geometry;
  const columnAxis = getWholeStepAxis(columnStep);
  const rowAxis = getWholeStepAxis(rowStep);

  // A screen grid can have whole steps yet start between voxel centres.
  // In that case every layer needs interpolation in the image plane.
  const fractionalOrigin =
    columnAxis === 0 &&
    rowAxis === 1 &&
    normalStep[0] === 0 &&
    normalStep[1] === 0 &&
    (!Number.isInteger(startIndex[0]) || !Number.isInteger(startIndex[1]));
  if (
    getNumberOfComponents(volume) !== 1 ||
    (!fractionalOrigin &&
      columnAxis !== undefined &&
      rowAxis !== undefined &&
      columnAxis !== rowAxis)
  ) {
    return false;
  }

  const [columns, rows, slices] = volume.dimensions;
  const layerCount = offsets.length;
  const rowStarts = getSlabLayerIndices(3 * layerCount);
  let alignedRows =
    columnStep[1] === 0 && columnStep[2] === 0 && rowStep[0] === 0;
  const frameReach =
    Math.abs((width - 1) * columnStep[2]) + Math.abs((height - 1) * rowStep[2]);
  let lowestFrame = Infinity;
  let highestFrame = -Infinity;

  for (let layer = 0; layer < layerCount; layer++) {
    const offset = offsets[layer];
    const at = 3 * layer;

    rowStarts[at] = snapToWholeNumber(startIndex[0] + offset * normalStep[0]);
    alignedRows &&= rowStarts[at] === rowStarts[0];
    rowStarts[at + 1] = snapToWholeNumber(
      startIndex[1] + offset * normalStep[1]
    );
    rowStarts[at + 2] = fractionalOrigin
      ? getSlabLayerStart(grid, offset, 2)[2]
      : snapToWholeNumber(startIndex[2] + offset * normalStep[2]);
    lowestFrame = Math.min(lowestFrame, rowStarts[at + 2] - frameReach);
    highestFrame = Math.max(highestFrame, rowStarts[at + 2] + frameReach);
  }

  const firstFrame = Math.max(0, Math.floor(lowestFrame) - 1) | 0;
  const lastFrame = Math.min(slices - 1, Math.ceil(highestFrame) + 1) | 0;
  const frames = slabFrames;

  if (
    firstFrame <= lastFrame &&
    !getReadableFrames(volume, firstFrame, lastFrame, frames)
  ) {
    frames.length = 0;

    return false;
  }

  const combine = getSlabCombine(slabType);
  const isSum = combine === COMBINE_SUM;
  const divide = slabType === SlabTypes.MEAN;
  const slab: ObliqueSlabRows = {
    frames,
    firstFrame,
    columns,
    rows,
    slices,
    stepI: columnStep[0],
    stepJ: columnStep[1],
    stepK: columnStep[2],
    useNearest: interpolationType === InterpolationType.NEAREST,
  };
  const integerRows =
    columnStep[2] === 0 &&
    frames.every((frame) => holdsIntegers(frame.constructor));
  const frameAt = (k: number) => frames[k - firstFrame];
  const sampleFrame =
    !alignedRows && columnStep[2] === 0
      ? createFrameSampler(
          volume.dimensions,
          width,
          slab.stepI,
          slab.stepJ,
          slab.useNearest,
          NaN,
          frameAt
        )
      : undefined;
  let sampleRow: ReturnType<typeof createRowSampler> | undefined;
  const plane: Point3 = [rowStarts[0], rowStarts[1], rowStarts[2]];
  const { values, missing, outside, samples } = getSlabRows(width);

  const projector =
    alignedRows && !slab.useNearest
      ? createRowProjector(
          volume.dimensions,
          width,
          plane[0],
          slab.stepI,
          frames,
          firstFrame,
          combine
        )
      : undefined;
  for (let row = 0; row < height; row++) {
    const count = projector?.project(rowStarts, layerCount, rowStep);
    if (count) {
      writeSlabRow(
        pixelData,
        row * width + projector.first,
        projector.stride,
        width,
        projector.values,
        undefined,
        projector.outside,
        outsideValue,
        isSum,
        divide,
        count,
        round
      );
      continue;
    }
    if (alignedRows && !sampleRow) {
      sampleRow = createRowSampler(
        volume.dimensions,
        width,
        plane[0],
        slab.stepI,
        slab.useNearest,
        NaN,
        frameAt
      );
    }
    let dense = false;
    for (let layer = 0; layer < layerCount; layer++) {
      const at = 3 * layer;
      const i = rowStarts[at];
      const j = rowStarts[at + 1];
      const k = rowStarts[at + 2];
      rowStarts[at] += rowStep[0];
      rowStarts[at + 1] += rowStep[1];
      rowStarts[at + 2] += rowStep[2];

      // A clipped row can contain missing samples. Only accumulate directly
      // into the maximum when the row sampler can preserve the NaN rules.
      const maximize =
        layer > 0 &&
        combine === COMBINE_MAXIMUM &&
        integerRows &&
        (dense || sampleFrame !== undefined);
      const target = layer === 0 || maximize ? values : samples;
      const sampled = sampleRow
        ? sampleRow(j, k, target, maximize)
        : sampleFrame?.(i, j, k, target, maximize);
      if (!sampled) {
        sampleObliqueRow(slab, i, j, k, width, layer === 0 ? values : samples);
      } else if (maximize) {
        continue;
      }

      if (layer === 0) {
        dense = integerRows && sampled === RowSample.Complete;
        if (!dense) {
          startSlabRow(
            volume.dimensions,
            plane,
            columnStep,
            rowStep,
            row,
            width,
            isSum,
            values,
            missing,
            outside
          );
        } else if (isSum) {
          missing.fill(0, 0, width);
        }
      } else if (dense && sampled === RowSample.Complete) {
        if (combine === COMBINE_MINIMUM) {
          for (let x = 0; x < width; x++)
            values[x] = Math.min(values[x], samples[x]);
        } else {
          for (let x = 0; x < width; x++) values[x] += samples[x];
        }
      } else {
        combineSlabSamples(values, missing, samples, width, combine);
      }
    }

    writeSlabRow(
      pixelData,
      row * width,
      1,
      width,
      values,
      missing,
      dense ? undefined : outside,
      outsideValue,
      isSum,
      divide,
      layerCount,
      round
    );
  }

  frames.length = 0;

  return true;
}

/**
 * Samples the slice of a volume that a geometry from getVolumeSliceGeometry
 * describes, through sampleVolumeGrid. A sample of a float volume is never
 * rounded. For an integer volume:
 * - Without keepFractions (the default) the pixels are in the array type of
 *   the volume, and a linear sample and any slab are rounded to the nearest
 *   whole number.
 * - With keepFractions, a sample that mixes voxels (a linear sample whose
 *   grid does not lie on voxel centres, a linear slab or an average slab) is
 *   a Float32Array and is not rounded, as the GPU volume path keeps the
 *   fraction. Any other sample, such as a straight cut on a slice of voxels
 *   or a nearest maximum slab, is in the array type of the volume and holds
 *   whole numbers already. getVolumeSliceArrayType gives the array type.
 *
 * With a slab, each pixel combines several samples along the normal of the
 * slice with the maximum, the minimum or the average, as the GPU volume path
 * does with the vtk.js image reslice mapper (slab type from the blend mode as
 * in planarVolumeSliceBlendMode, no trapezoid integration, which core leaves
 * off). Each sample is taken with the interpolation type, as the texture of
 * the mapper is read, and the average divides by the number of samples taken.
 * The sample positions are those of the mapper:
 * - For a straight cut, whose rows and columns follow two axes of a volume
 *   with axes at right angles, they are those of the shader for every pixel,
 *   also near a face of the volume, where the shader moves its later samples
 *   closer together (getStraightCutSlabOffsets).
 * - For any other cut they are those of a pixel whose samples all lie in the
 *   volume (getSlabSampleOffsets), and a sample outside the volume is left
 *   out. The mapper does not count such a sample and moves the later samples
 *   of that pixel nearer to the plane, so the two differ for a pixel whose
 *   slab leaves the volume. The layers that miss the volume for every pixel
 *   are not sampled (getObliqueSlabOffsets), so the work stays bounded for any
 *   thickness and the values do not change.
 * A slab with a sample spacing (`VolumeSliceSlab.sampleSpacing`) takes even
 * samples as far as the mapper's reach instead (getEvenSlabOffsets), for a
 * slab that no GPU picture has to match.
 *
 * A slab of a straight cut along the voxel grid is the maximum, minimum or
 * mean of gathered planes (`gatherStraightSlab`); a slab of any other grid is
 * sampled pixel by pixel, all its layers at once (`sampleObliqueSlab`). Both
 * give the values of the layer-by-layer loop (`sampleSlab`) bit for bit, and
 * that loop samples what they do not take: a volume of several components,
 * and a slab that reads a frame held in no array.
 * The mapper works in single precision on the GPU, and its average is a
 * float. Without keepFractions the average of an integer volume is rounded.
 * A slab of zero thickness, or of a blend mode without a slab type, gives the
 * plain slice.
 *
 * A volume of several components per voxel (an RGB or RGBA volume) gives as
 * many values per pixel, one after the other, each component sampled and
 * combined on its own.
 *
 * @returns The pixels and their lowest and highest value.
 */
function sampleVolumeSlice(
  options: SampleVolumeSliceOptions
): SampledVolumeSlice {
  return sampleVolumeSliceWith(options, true);
}

/**
 * The slice of `sampleVolumeSlice` with its slab sampled by the general loop
 * only, one `sampleVolumeGrid` call per layer (`sampleSlab`), with no gather
 * and no sampler made for slabs: the reference that the fast slab loops give
 * bit for bit, for the tests.
 *
 * @internal
 */
function sampleVolumeSliceByLayers(
  options: SampleVolumeSliceOptions
): SampledVolumeSlice {
  return sampleVolumeSliceWith(options, false);
}

/**
 * `sampleVolumeSlice`, with the fast slab loops (`gatherStraightSlab`,
 * `sampleObliqueSlab`) when `fastSlabs` is set, else with the general loop
 * of `sampleSlab` for every slab.
 */
function sampleVolumeSliceWith(
  options: SampleVolumeSliceOptions,
  fastSlabs: boolean
): SampledVolumeSlice {
  const {
    volume,
    geometry,
    interpolationType = InterpolationType.NEAREST,
    outsideValue = 0,
  } = options;
  const { width, height } = geometry;
  const { grid, slabType, offsets, ArrayType, round } =
    planVolumeSlice(options);
  const numberOfComponents = getNumberOfComponents(volume);
  const length = width * height * numberOfComponents;
  const pixelData =
    options.pixelData instanceof ArrayType &&
    options.pixelData.length === length
      ? options.pixelData
      : (new ArrayType(length) as PixelDataTypedArray);

  if (offsets.length === 1) {
    const { min, max } = sampleVolumeGrid({
      volume,
      pixelData,
      width,
      height,
      startIndex: grid.startIndex,
      columnStep: grid.columnStep,
      rowStep: grid.rowStep,
      interpolationType,
      outsideValue,
      round,
      numberOfComponents,
    });

    return { pixelData, min, max };
  }

  const plan = { grid, slabType, offsets, ArrayType, round };

  if (
    !(
      fastSlabs &&
      gatherStraightSlab(
        volume,
        geometry,
        plan,
        interpolationType,
        pixelData,
        outsideValue
      )
    ) &&
    !(
      fastSlabs &&
      sampleObliqueSlab(
        volume,
        geometry,
        plan,
        interpolationType,
        pixelData,
        outsideValue
      )
    )
  ) {
    sampleSlab(
      volume,
      geometry,
      grid,
      offsets,
      slabType,
      interpolationType,
      pixelData,
      outsideValue,
      round,
      numberOfComponents
    );
  }

  return { pixelData, ...getValueRange(pixelData) };
}

/**
 * Returns whether a step moves by exactly one voxel along an axis and not at
 * all along the others.
 */
function isUnitStepAlong(step: Point3, axis: number): boolean {
  return step.every((value, index) => value === (index === axis ? 1 : 0));
}

/**
 * The frame of the volume that a slice is, as the volume holds it: the slice
 * of the acquisition plane (its normal along the frame axis, the k axis of
 * the volume) on the centre of a frame, with no slab, whose columns and rows
 * are those of the frame in the order of the frame (`getFrameArray`), and
 * whose array type is the one that a sample of it gives. The draw step can
 * show that array as it is: nothing is sampled and nothing copied.
 *
 * Undefined for any other slice. A slice of the acquisition plane is still
 * gathered (`gatherVolumeSlice`), one copy, for a frame seen from its back,
 * whose rows run the other way along j, for a frame held in an array of
 * another type than the slice (the type of the volume), and for a frame
 * held in no array of the frame size (`getFrameArray` gives none: a frame
 * that has not arrived reads as zeros).
 */
function getFrameOfVolumeSlice(
  options: SampleVolumeSliceOptions
): PixelDataTypedArray | undefined {
  const { volume, geometry } = options;

  if (getNumberOfComponents(volume) !== 1) {
    return;
  }

  const { grid, offsets, ArrayType } = planVolumeSlice(options);
  const { startIndex, columnStep, rowStep } = grid;
  const [columns, rows] = volume.dimensions;

  if (
    offsets.length !== 1 ||
    geometry.width !== columns ||
    geometry.height !== rows ||
    !isUnitStepAlong(columnStep, 0) ||
    !isUnitStepAlong(rowStep, 1) ||
    startIndex[0] !== 0 ||
    startIndex[1] !== 0 ||
    !Number.isInteger(startIndex[2])
  ) {
    return;
  }

  const frame = getFrameArray(volume, startIndex[2]);

  return frame?.constructor === ArrayType ? frame : undefined;
}

/**
 * Samples a slice whose grid is a straight cut of the volume, with no slab:
 * a plane of the voxel grid (the acquisition plane or one of the two planes
 * across the frames), on voxel centres or between two planes of voxels, as
 * an overlay on another volume's plane lies. Each pixel is a copy of one
 * voxel, or the mix of the two voxels on either side of the plane, read from
 * the arrays of the frames (`sampleStraightCutGrid`): the values that
 * `sampleVolumeSlice` gives, with no call of its general loop. Only the rows
 * from `firstRow` on, `rowCount` of them, are written; a plane across the
 * frames has one row per frame, so a frame that arrives changes one row. With
 * `rowRanges`, the lowest and highest value of each row written is kept
 * there, from index 0 for `firstRow`.
 *
 * A slice with a slab along the normal of such a cut, whole, is the maximum,
 * minimum or mean of the gathered planes of its layers
 * (`gatherStraightSlab`), with the values of `sampleVolumeSlice`.
 *
 * @returns the pixels and the lowest and highest value of the rows written,
 *   or undefined for a slice that is not such a cut, has several components,
 *   reads a frame held in no array, or asks for some rows of a slab:
 *   `sampleVolumeSlice` samples that one.
 */
function gatherVolumeSlice(
  options: SampleVolumeSliceOptions,
  firstRow = 0,
  rowCount = options.geometry.height,
  rowRanges?: { min: Float64Array; max: Float64Array }
): SampledVolumeSlice | undefined {
  const {
    volume,
    geometry,
    interpolationType = InterpolationType.NEAREST,
    outsideValue = 0,
  } = options;

  if (getNumberOfComponents(volume) !== 1) {
    return;
  }

  const plan = planVolumeSlice(options);
  const { grid, offsets, ArrayType, round } = plan;
  const { width, height } = geometry;
  const length = width * height;
  const takePixelData = () =>
    options.pixelData instanceof ArrayType &&
    options.pixelData.length === length
      ? options.pixelData
      : (new ArrayType(length) as PixelDataTypedArray);

  if (offsets.length !== 1) {
    if (
      firstRow !== 0 ||
      rowCount !== height ||
      rowRanges ||
      !getStraightSlabAxes(grid, width, height)
    ) {
      return;
    }

    const slabPixels = takePixelData();

    return gatherStraightSlab(
      volume,
      geometry,
      plan,
      interpolationType,
      slabPixels,
      outsideValue
    )
      ? { pixelData: slabPixels, ...getValueRange(slabPixels) }
      : undefined;
  }

  const pixelData = takePixelData();
  const { startIndex, rowStep, columnStep } = grid;
  const range = sampleStraightCutGrid(
    {
      volume,
      pixelData: pixelData.subarray(
        firstRow * width,
        (firstRow + rowCount) * width
      ) as PixelDataTypedArray,
      width,
      height: rowCount,
      startIndex: [
        startIndex[0] + firstRow * rowStep[0],
        startIndex[1] + firstRow * rowStep[1],
        startIndex[2] + firstRow * rowStep[2],
      ],
      columnStep,
      rowStep,
      interpolationType,
      outsideValue,
      round,
    },
    rowRanges
  );

  return range && { pixelData, ...range };
}

/**
 * The frame that each row of a slice reads, when each row of the slice reads
 * one frame: a straight cut across the frames (its rows follow the frame
 * axis, the k axis, by whole frames, as the two planes of the voxel grid
 * across the frames do), with no slab. Row r reads frame
 * `firstFrame + r * frameStep`. Undefined for any other slice.
 */
function getVolumeSliceFrameRows(
  options: SampleVolumeSliceOptions
): { firstFrame: number; frameStep: number } | undefined {
  const { grid, offsets } = planVolumeSlice(options);
  const { startIndex, rowStep, columnStep } = grid;

  if (
    offsets.length !== 1 ||
    getStepAxis(rowStep) !== 2 ||
    !Number.isInteger(rowStep[2]) ||
    columnStep[2] !== 0 ||
    !Number.isInteger(startIndex[2])
  ) {
    return;
  }

  return { firstFrame: startIndex[2], frameStep: rowStep[2] };
}

/**
 * The frames (k slices) of the volume that a sample of a slice can read: from
 * the lowest to the highest frame that a pixel of the slice, or a layer of its
 * slab, reaches, each fractional frame index widened to the frames on both
 * sides of it, which a linear sample mixes, and clamped to the frames of the
 * volume. The frame index is linear across the grid, so the corners of the
 * grid hold its extremes. Undefined when the slice reaches no frame of the
 * volume.
 */
function getVolumeSliceFrameSpan(
  options: SampleVolumeSliceOptions
): { first: number; last: number } | undefined {
  const { volume, geometry } = options;
  const { grid, offsets } = planVolumeSlice(options);
  const { startIndex, columnStep, rowStep, normalStep } = grid;
  const columnReach = (geometry.width - 1) * columnStep[2];
  const rowReach = (geometry.height - 1) * rowStep[2];
  const layerReaches = offsets.map((offset) => offset * normalStep[2]);
  let low = Infinity;
  let high = -Infinity;

  for (const corner of [0, columnReach, rowReach, columnReach + rowReach]) {
    for (const layer of layerReaches) {
      const frame = startIndex[2] + corner + layer;

      low = Math.min(low, frame);
      high = Math.max(high, frame);
    }
  }

  const first = Math.max(0, Math.floor(low));
  const last = Math.min(volume.dimensions[2] - 1, Math.ceil(high));

  return first <= last ? { first, last } : undefined;
}

export {
  sampleVolumeSlice as default,
  sampleVolumeSlice,
  sampleVolumeSliceByLayers,
  getFrameOfVolumeSlice,
  gatherVolumeSlice,
  getVolumeSliceFrameRows,
  getVolumeSliceFrameSpan,
  getValueRange,
  getSlabSampleOffsets,
  getNumberOfComponents,
  getVolumeSliceArrayType,
  getVolumeSliceSampleCount,
  getEvenSlabSampleCount,
  getVoxelStepSlabSpacing,
};
export type { SampleVolumeSliceOptions, SampledVolumeSlice, VolumeSliceSlab };
