import type { Types } from '@cornerstonejs/core';
import { utilities as csUtils } from '@cornerstonejs/core';

export type ThresholdInformation = {
  volume: Types.IImageVolume;
  lower: number;
  upper: number;
};

/** A millionth of a voxel. Where two voxels share an edge, a tilted grid gives a
 * number just below or above it. With this shift the upper voxel gets the edge,
 * as with exact numbers. */
const UPPER_SIDE = 1e-6;

/**
 * Given the center of a voxel in world coordinates, calculate the voxel
 * corners in world coords to calculate the voxel overlap in another volume
 *
 * @param voxelDirection - the direction of the grid of the voxel. Without it the
 * edges of the voxel lie along the axes of the world.
 * @returns the first and the last voxel of the other volume along each axis.
 * The last one comes before the first one along an axis without an overlap.
 */
export function getVoxelOverlap(
  imageData,
  dimensions,
  voxelSpacing,
  voxelCenter,
  voxelDirection?: Types.Mat3
): Types.BoundsIJK {
  // Pre-calculate half spacings
  const halfSpacingX = voxelSpacing[0] / 2;
  const halfSpacingY = voxelSpacing[1] / 2;
  const halfSpacingZ = voxelSpacing[2] / 2;

  const shift = voxelDirection?.every((value) => value % 1 === 0)
    ? 0
    : UPPER_SIDE;

  /** The voxel of the other volume at a corner, given by the way from the
   * center along the edges. */
  const cornerIJK = (x: number, y: number, z: number): Types.Point3 => {
    if (!voxelDirection)
      return csUtils.transformWorldToIndex(imageData, [
        voxelCenter[0] + x,
        voxelCenter[1] + y,
        voxelCenter[2] + z,
      ]) as Types.Point3;
    const corner = [0, 1, 2].map(
      (axis) =>
        voxelCenter[axis] +
        x * voxelDirection[axis] +
        y * voxelDirection[3 + axis] +
        z * voxelDirection[6 + axis]
    ) as Types.Point3;
    return csUtils
      .transformWorldToIndexContinuous(imageData, corner)
      .map((index) => Math.round(index + shift)) as Types.Point3;
  };

  // Pre-allocate array for 8 corners
  const voxelCornersIJK = new Array(8);

  // Calculate first corner
  voxelCornersIJK[0] = cornerIJK(-halfSpacingX, -halfSpacingY, -halfSpacingZ);

  // Define offsets for remaining 7 corners
  const offsets = [
    [1, -1, -1],
    [-1, 1, -1],
    [1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [-1, 1, 1],
    [1, 1, 1],
  ];

  // Calculate remaining corners
  for (let i = 0; i < 7; i++) {
    const [xOff, yOff, zOff] = offsets[i];
    voxelCornersIJK[i + 1] = cornerIJK(
      xOff * halfSpacingX,
      yOff * halfSpacingY,
      zOff * halfSpacingZ
    );
  }

  const overlapAlong = (axis: number): Types.Point2 => {
    let min = Infinity;
    let max = -Infinity;
    for (const corner of voxelCornersIJK) {
      min = Math.min(min, corner[axis]);
      max = Math.max(max, corner[axis]);
    }
    return [Math.max(0, min), Math.min(dimensions[axis] - 1, max)];
  };

  return [overlapAlong(0), overlapAlong(1), overlapAlong(2)];
}

const segmentIndicesCache = new Map<
  string,
  { indices: number[]; isDirty: boolean }
>();

export const setSegmentationDirty = (segmentationId: string) => {
  const cached = segmentIndicesCache.get(segmentationId);
  if (cached) {
    cached.isDirty = true;
  }
};

export const setSegmentationClean = (segmentationId: string) => {
  const cached = segmentIndicesCache.get(segmentationId);
  if (cached) {
    cached.isDirty = false;
  }
};

/** Forgets the indices of a removed segmentation. Its id can be used again. */
export const clearCachedSegmentIndices = (segmentationId: string) => {
  segmentIndicesCache.delete(segmentationId);
};

/** Forgets the indices of every segmentation, for a reset of the state. */
export const clearAllCachedSegmentIndices = () => {
  segmentIndicesCache.clear();
};

export const getCachedSegmentIndices = (segmentationId: string) => {
  const cached = segmentIndicesCache.get(segmentationId);
  if (cached && !cached.isDirty) {
    return cached.indices;
  }
  return null;
};

export const setCachedSegmentIndices = (
  segmentationId: string,
  indices: number[]
) => {
  segmentIndicesCache.set(segmentationId, { indices, isDirty: false });
};
