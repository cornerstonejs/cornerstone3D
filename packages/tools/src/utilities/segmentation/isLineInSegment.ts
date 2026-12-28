import type { Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';

/**
 * Determines if there is a point between point1 and point2 which is not
 * contained in the segmentation
 */
export default function isLineInSegment(
  point1: Types.Point3,
  point2: Types.Point3,
  isInSegment
) {
  const ijk1 = isInSegment.toIJK(point1);
  const ijk2 = isInSegment.toIJK(point2);
  const testPoint = vec3.create();
  const { testIJK } = isInSegment;
  const delta = vec3.sub(vec3.create(), ijk1, ijk2);

  // An outline runs halfway between two voxels. Test twice for each index
  // value between the two points, because steps of a whole voxel would land on
  // the borders between voxels and miss a gap of one voxel.
  const testSize = 2 * Math.round(Math.max(...delta.map(Math.abs)));
  const unitDelta = vec3.scale(vec3.create(), delta, 1 / testSize);

  for (let i = 1; i < testSize; i++) {
    vec3.scaleAndAdd(testPoint, ijk2, unitDelta, i);
    if (!testIJK(testPoint)) {
      return false;
    }
  }
  return true;
}

/**
 * Creates a function that tests if points are contained in the segment using raw volume metadata
 * @param width - The width (dimension[0]) of the volume
 * @param dimensions - The dimensions of the volume
 * @param imageData - The imageData object containing worldToIndex transformation
 * @param voxelManager - The voxelManager instance for getting values at indices
 * @param segmentIndex - The index of the segment to test for
 * @param containedSegmentIndices - Optional set of additional segment indices to consider as contained
 */
function createIsInSegmentMetadata({
  dimensions,
  imageData,
  voxelManager,
  segmentIndex,
  containedSegmentIndices,
}: {
  dimensions: number[];
  imageData: vtkImageData;
  voxelManager: Types.IVoxelManager<number>;
  segmentIndex: number;
  containedSegmentIndices?: Set<number>;
}) {
  const [width, height, depth = 1] = dimensions;

  // An outline around voxels at the edge of the image runs outside of it. An
  // index beyond the last column would read the first voxel of the next row.
  const testIJK = (ijk) => {
    const [i, j, k] = Array.from<number>(ijk).map(Math.round);
    if (i < 0 || j < 0 || k < 0 || i >= width || j >= height || k >= depth) {
      return false;
    }
    const value = voxelManager.getAtIndex(
      i + (j + k * height) * width
    ) as number;
    return value === segmentIndex || !!containedSegmentIndices?.has(value);
  };

  return {
    testCenter: (point1, point2) => {
      const point = vec3.add(vec3.create(), point1, point2).map((it) => it / 2);
      return testIJK(imageData.worldToIndex(point as vec3));
    },

    toIJK: (point) => imageData.worldToIndex(point as vec3),

    testIJK,
  };
}

export { createIsInSegmentMetadata, isLineInSegment };
