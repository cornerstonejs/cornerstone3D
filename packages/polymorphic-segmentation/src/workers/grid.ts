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

/**
 * The world axes of a grid whose rows, columns and slices run along them, so
 * each world coordinate depends on one voxel index. Undefined for a rotated or
 * tilted grid.
 *
 * @param drift - How far the grid may run off its axes from end to end, in
 * voxels. By default not at all.
 */
export function getAxes(imageData, drift = 0): Axis[] | undefined {
  const direction = imageData.getDirection();
  const dimensions = imageData.getDimensions();
  const strides = [1, dimensions[0], dimensions[0] * dimensions[1]];
  const indexToWorld = createPositionCallback(imageData);
  const axes: Axis[] = [];
  const spacing = imageData.getSpacing();
  const limit = drift * Math.min(...spacing.map(Math.abs));
  const extent = (d: number, axis: number) =>
    Math.abs(direction[3 * d + axis] * spacing[d]) *
    Math.max(1, dimensions[d] - 1);
  for (let axis = 0; axis < 3; axis++) {
    const indices = [0, 1, 2].filter((d) => extent(d, axis) > limit);
    const dimension = indices[0];
    if (indices.length !== 1 || axes.some((a) => a.dimension === dimension)) {
      return;
    }

    // Use the exact same sampled coordinates (including Float32 rounding)
    // as VoxelManager.forEach. Store them in ascending world order.
    const ijk = [0, 0, 0];
    const size = dimensions[dimension];
    const reversed = direction[3 * dimension + axis] * spacing[dimension] < 0;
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

/** The axes of any grid in voxels, each at the world axis that it is closest to
 * and in its direction. On a small tilt they are in the order of `getAxes`. */
export function getVoxelAxes(imageData): Axis[] {
  const direction: number[] = Array.from(imageData.getDirection());
  const dimensions = imageData.getDimensions();
  const strides = [1, dimensions[0], dimensions[0] * dimensions[1]];
  const axes: Axis[] = [];
  const closestFirst = direction
    .map((value, n) => ({ value, dimension: Math.floor(n / 3), axis: n % 3 }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  for (const { value, dimension, axis } of closestFirst) {
    if (axes[axis] || axes.some((a) => a?.dimension === dimension)) continue;
    const size = dimensions[dimension];
    const isReversed = value < 0;
    axes[axis] = {
      dimension,
      positions: Float64Array.from({ length: size }, (_, i) =>
        isReversed ? i - (size - 1) : i
      ),
      stride: strides[dimension] * (isReversed ? -1 : 1),
    };
  }
  return axes;
}
