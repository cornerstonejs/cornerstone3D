import { mat4, vec3 } from 'gl-matrix';
import type { Types } from '@cornerstonejs/core';
import type { InitializedOperationData } from '../BrushStrategy';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';

/** A flat voxel offset is portable only between equal grids. Otherwise
 * transform the mask voxel center to the nearest source sample in world
 * space. Compute the affine once per stroke update, outside the fill loop. */
function sourceAt({
  imageData,
  imageVoxelManager,
  segmentationImageData,
}: InitializedOperationData) {
  if (!imageData || !imageVoxelManager) return;
  const [width, height] = segmentationImageData.getDimensions();
  const [nx, ny, nz] = imageData.getDimensions();
  const matrix = mat4.multiply(
    mat4.create(),
    imageData.getWorldToIndex(),
    segmentationImageData.getIndexToWorld()
  );
  if (
    width === nx &&
    height === ny &&
    segmentationImageData.getDimensions()[2] === nz &&
    mat4.equals(matrix, mat4.create())
  ) {
    return (index: number) => imageVoxelManager.getAtIndex(index);
  }
  const plane = width * height;
  return (index: number) => {
    const i = index % width;
    const j = Math.floor((index % plane) / width);
    const k = Math.floor(index / plane);
    const x = Math.round(
      matrix[0] * i + matrix[4] * j + matrix[8] * k + matrix[12]
    );
    const y = Math.round(
      matrix[1] * i + matrix[5] * j + matrix[9] * k + matrix[13]
    );
    const z = Math.round(
      matrix[2] * i + matrix[6] * j + matrix[10] * k + matrix[14]
    );
    if (x >= 0 && x < nx && y >= 0 && y < ny && z >= 0 && z < nz)
      return imageVoxelManager.getAtIJK(x, y, z);
  };
}

export default {
  [StrategyCallbacks.CreateIsInThreshold]: (
    operationData: InitializedOperationData
  ) => {
    const { segmentIndex, configuration } = operationData;
    const threshold = configuration?.threshold;
    if (!threshold || !segmentIndex) return;
    const read = sourceAt(operationData);
    const float32 =
      operationData.imageVoxelManager?.getConstructor?.() === Float32Array;
    return (index: number) => {
      const value = read?.(index);
      if (value === undefined) return false;
      if (!threshold.range?.length) return !threshold.isDynamic;
      const [lower, upper] = threshold.range;
      if (Array.isArray(value)) {
        const gray = vec3.length(value as Types.Point3);
        return lower <= gray && gray <= upper;
      }
      // A dynamic brush can update the limits between reads.
      return float32
        ? Math.fround(lower) <= value && value <= Math.fround(upper)
        : lower <= value && value <= upper;
    };
  },
};
