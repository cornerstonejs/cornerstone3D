import type { Types } from '@cornerstonejs/core';
import { utilities, cache } from '@cornerstonejs/core';
import { getVoxelOverlap } from '../segmentation/utilities';
import {
  getRequestedDimensionGroups,
  requireDimensionGroupData,
} from './dimensionGroupData';

/**
 * Gets the scalar data for a series of dimension groups for either a single
 * coordinate or a segmentation mask, it will return the an array of scalar
 * data for a single coordinate or an array of arrays for a segmentation.
 *
 * Every group must hold the slices that are read, that of the coordinate or those
 * under the mask. A slice that is still loading, or that failed, has no values.
 *
 * @param dynamicVolume - 4D volume to compute dimension group data from
 * @param options - dimensionGroupNumbers: which dimension groups to use (1-based), if left
 * blank, gets data over all dimension groups
 *        Note: dimensionGroupNumber starts at 1 in 4D DICOM specification
 * maskVolumeId: segmentationId to get dimension group data of
 * worldCoordinate: world coordinate to get dimension group data of
 * @returns For a coordinate, its value in each requested group. For a mask
 * `[values, ijkCoords]`: `ijkCoords[n]` is the index of a marked voxel in the mask,
 * and `values[n]` has its value in each requested group. When the mask has another
 * grid, this is the mean of the voxels of the volume that lie under the voxel of
 * the mask, or NaN when there are none.
 * @throws {Error} If one of the groups does not hold a slice that is read, or does not exist
 */
function getDataInTime(
  dynamicVolume: Types.IDynamicImageVolume,
  options: {
    dimensionGroupNumbers?: number[];
    // @deprecated
    frameNumbers?: number[];
    maskVolumeId?: string;
    worldCoordinate?: Types.Point3;
  }
): number[] | number[][] {
  let dataInTime;

  // if dimensionGroupNumbers is not provided, all dimension groups are selected (1-based)
  const dimensionGroups = getRequestedDimensionGroups(dynamicVolume, options);

  // You only need to provide either maskVolumeId OR worldCoordinate.
  // Throws error if neither maskVolumeId or worldCoordinate is given,
  // throws error if BOTH maskVolumeId and worldCoordinate is given
  if (!options.maskVolumeId && !options.worldCoordinate) {
    throw new Error(
      'You should provide either maskVolumeId or imageCoordinate'
    );
  }

  if (options.maskVolumeId && options.worldCoordinate) {
    throw new Error('You can only use one of maskVolumeId or imageCoordinate');
  }

  if (options.maskVolumeId) {
    const segmentationVolume = cache.getVolume(options.maskVolumeId);

    if (!segmentationVolume) {
      throw new Error('Segmentation volume not found');
    }

    const [dataInTime, ijkCoords] = _getDimensionGroupDataMask(
      dimensionGroups,
      dynamicVolume,
      segmentationVolume
    );

    return [dataInTime, ijkCoords];
  }

  if (options.worldCoordinate) {
    const dataInTime = _getDimensionGroupDataCoordinate(
      dimensionGroups,
      options.worldCoordinate,
      dynamicVolume
    );

    return dataInTime;
  }

  return dataInTime;
}

function _getDimensionGroupDataCoordinate(dimensionGroups, coordinate, volume) {
  const { dimensions, imageData } = volume;
  const index = imageData.worldToIndex(coordinate);

  index[0] = Math.floor(index[0]);
  index[1] = Math.floor(index[1]);
  index[2] = Math.floor(index[2]);

  if (!utilities.indexWithinDimensions(index, dimensions)) {
    throw new Error('outside bounds');
  }

  requireDimensionGroupData(volume, dimensionGroups, [index[2]]);

  // calculate offset for index
  const yMultiple = dimensions[0];
  const zMultiple = dimensions[0] * dimensions[1];
  const value = [];

  dimensionGroups.forEach((dimensionGroupNumber) => {
    const scalarIndex = index[2] * zMultiple + index[1] * yMultiple + index[0];
    value.push(
      volume.voxelManager.getAtIndexAndDimensionGroup(
        scalarIndex,
        dimensionGroupNumber
      )
    );
  });

  return value;
}

/**
 * Whether each voxel of the mask lies on the voxel of the volume with the same
 * index. Two volumes of one size can still lie at another place, or be turned.
 * A tenth of a voxel leaves room for rounded positions.
 */
function _isOnSameGrid(volume, mask): boolean {
  if (
    !mask.dimensions.every((size, axis) => size === volume.dimensions[axis])
  ) {
    return false;
  }

  const [i, j, k] = mask.dimensions.map((size) => size - 1);
  const corners = [
    [0, 0, 0],
    [i, 0, 0],
    [0, j, 0],
    [0, 0, k],
  ] as Types.Point3[];

  return corners.every((corner) =>
    utilities
      .transformWorldToIndexContinuous(
        volume.imageData,
        utilities.transformIndexToWorld(mask.imageData, corner)
      )
      .every((index, axis) => Math.abs(index - corner[axis]) < 0.1)
  );
}

function _getDimensionGroupDataMask(
  dimensionGroups,
  dynamicVolume,
  segmentationVolume
) {
  const { imageData: maskImageData } = segmentationVolume;
  const segVoxelManager = segmentationVolume.voxelManager;

  const scalarDataLength = segVoxelManager.getScalarDataLength();

  // Pre-allocate memory for array
  const nonZeroVoxelIndices = [];
  nonZeroVoxelIndices.length = scalarDataLength;

  // Get the index of every non-zero voxel in mask
  let actualLen = 0;
  for (let i = 0, len = scalarDataLength; i < len; i++) {
    if (segVoxelManager.getAtIndex(i) !== 0) {
      nonZeroVoxelIndices[actualLen++] = i;
    }
  }

  // Trim the array to actual size
  nonZeroVoxelIndices.length = actualLen;

  const nonZeroVoxelValuesInTime = [];
  const isSameVolume =
    dynamicVolume.voxelManager.getScalarDataLength() === scalarDataLength &&
    JSON.stringify(dynamicVolume.spacing) ===
      JSON.stringify(segmentationVolume.spacing) &&
    _isOnSameGrid(dynamicVolume, segmentationVolume);

  const ijkCoords = [];

  // if the segmentation mask has the grid of the dynamic volume (one dimension group)
  // means we can just return the scalar data for the non-zero voxels
  if (isSameVolume) {
    const [columns, rows] = segmentationVolume.dimensions;

    requireDimensionGroupData(
      dynamicVolume,
      dimensionGroups,
      new Set(nonZeroVoxelIndices.map((i) => Math.floor(i / (columns * rows))))
    );

    for (let i = 0; i < nonZeroVoxelIndices.length; i++) {
      const valuesInTime = [];
      const index = nonZeroVoxelIndices[i];
      for (let j = 0; j < dimensionGroups.length; j++) {
        valuesInTime.push(
          dynamicVolume.voxelManager.getAtIndexAndDimensionGroup(
            index,
            dimensionGroups[j]
          )
        );
      }
      nonZeroVoxelValuesInTime.push(valuesInTime);
      ijkCoords.push(segVoxelManager.toIJK(index));
    }

    return [nonZeroVoxelValuesInTime, ijkCoords];
  }

  // In case that the segmentation mask has another grid than the dynamic volume (one dimension group)
  // then we need to consider each voxel in the segmentation mask and check if it
  // overlaps with the other volume, and if so we need to average the values of the
  // overlapping voxels.
  const checkedSlices = new Set<number>();
  const callback = ({
    pointLPS: segPointLPS,
    value: segValue,
    pointIJK: segPointIJK,
  }) => {
    if (segValue === 0) {
      // not interested
      return;
    }

    // Then for each non-zero voxel in the segmentation mask, we should
    // again perform the pointInShapeCallback to run the averaging callback
    // function to get the average value of the overlapping voxels.
    const overlapIJKMinMax = getVoxelOverlap(
      dynamicVolume.imageData,
      dynamicVolume.dimensions,
      dynamicVolume.spacing,
      segPointLPS
    );

    const [, , [firstSlice, lastSlice]] = overlapIJKMinMax;

    for (let k = firstSlice; k <= lastSlice; k++) {
      if (!checkedSlices.has(k)) {
        requireDimensionGroupData(dynamicVolume, dimensionGroups, [k]);
        checkedSlices.add(k);
      }
    }

    // count represents the number of voxels of the dynamic volume that represents
    // one voxel of the segmentation mask
    let count = 0;
    // One sum for each requested group, as a group can be requested twice. `map`
    // would make sums of whole numbers when the groups come as a typed array.
    const sums = new Array<number>(dimensionGroups.length).fill(0);

    const averageCallback = ({ index }) => {
      for (let i = 0; i < dimensionGroups.length; i++) {
        sums[i] += dynamicVolume.voxelManager.getAtIndexAndDimensionGroup(
          index,
          dimensionGroups[i]
        );
      }
      count++;
    };

    // forEach takes the two limits of an axis in any order
    if (overlapIJKMinMax.every(([first, last]) => first <= last)) {
      dynamicVolume.voxelManager.forEach(averageCallback, {
        imageData: dynamicVolume.imageData,
        boundsIJK: overlapIJKMinMax,
      });
    }

    // The loop over the mask reuses its point for the next voxel.
    ijkCoords.push([...segPointIJK]);
    nonZeroVoxelValuesInTime.push(sums.map((sum) => sum / count));
  };

  // Since we have the non-zero voxel indices of the segmentation mask,
  // we theoretically can use them, however, we kind of need to compute the
  // pointLPS for each of the non-zero voxel indices, which is a bit of a pain.
  // Todo: consider using the nonZeroVoxelIndices to compute the pointLPS
  segmentationVolume.voxelManager.forEach(callback, {
    imageData: maskImageData,
  });

  return [nonZeroVoxelValuesInTime, ijkCoords];
}

export default getDataInTime;
