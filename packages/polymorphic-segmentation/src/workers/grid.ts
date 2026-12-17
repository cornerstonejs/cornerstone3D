import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';

export type Axis = {
  dimension: number;
  positions: Float64Array;
  stride: number;
};

export function createGrid({ dimensions, origin, direction, spacing }) {
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(dimensions);
  imageData.setOrigin(origin);
  imageData.setDirection(direction);
  imageData.setSpacing(spacing);
  return imageData;
}

// A world axis must depend on exactly one voxel index. For other transforms
// (including tiny off-axis components) use the original per-voxel projection.
export function getAxes(imageData): Axis[] | undefined {
  const direction = imageData.getDirection();
  const dimensions = imageData.getDimensions();
  const strides = [1, dimensions[0], dimensions[0] * dimensions[1]];
  const indexToWorld = createPositionCallback(imageData);
  const axes: Axis[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const indices = [0, 1, 2].filter((d) => direction[3 * d + axis] !== 0);
    const dimension = indices[0];
    if (indices.length !== 1 || axes.some((a) => a.dimension === dimension)) {
      return;
    }

    // Use the exact same sampled coordinates (including Float32 rounding)
    // as VoxelManager.forEach. Store them in ascending world order.
    const ijk = [0, 0, 0];
    const size = dimensions[dimension];
    const reversed =
      direction[3 * dimension + axis] * imageData.getSpacing()[dimension] < 0;
    const positions = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      ijk[dimension] = reversed ? size - 1 - i : i;
      positions[i] = indexToWorld(ijk)[axis];
    }
    axes.push({
      dimension,
      positions,
      stride: strides[dimension] * (reversed ? -1 : 1),
    });
  }
  return axes;
}
