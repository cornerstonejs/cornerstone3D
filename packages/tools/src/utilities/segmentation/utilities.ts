import type { Types } from '@cornerstonejs/core';
import { utilities as csUtils } from '@cornerstonejs/core';

export type ThresholdInformation = {
  volume: Types.IImageVolume;
  lower: number;
  upper: number;
};

/**
 * Given the center of a voxel in world coordinates, calculate the voxel
 * corners in world coords to calculate the voxel overlap in another volume
 *
 * @returns the first and the last voxel of the other volume along each axis.
 * The last one comes before the first one along an axis without an overlap.
 */
export function getVoxelOverlap(
  imageData,
  dimensions,
  voxelSpacing,
  voxelCenter
): Types.BoundsIJK {
  // Pre-calculate half spacings
  const halfSpacingX = voxelSpacing[0] / 2;
  const halfSpacingY = voxelSpacing[1] / 2;
  const halfSpacingZ = voxelSpacing[2] / 2;

  // Pre-allocate array for 8 corners
  const voxelCornersIJK = new Array(8);

  // Calculate first corner
  voxelCornersIJK[0] = csUtils.transformWorldToIndex(imageData, [
    voxelCenter[0] - halfSpacingX,
    voxelCenter[1] - halfSpacingY,
    voxelCenter[2] - halfSpacingZ,
  ]) as Types.Point3;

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
    voxelCornersIJK[i + 1] = csUtils.transformWorldToIndex(imageData, [
      voxelCenter[0] + xOff * halfSpacingX,
      voxelCenter[1] + yOff * halfSpacingY,
      voxelCenter[2] + zOff * halfSpacingZ,
    ]) as Types.Point3;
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
