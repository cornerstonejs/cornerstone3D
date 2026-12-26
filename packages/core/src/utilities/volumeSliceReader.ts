import type { PixelDataTypedArray, Point3 } from '../types';

/** What the reader needs of the voxel manager of a volume. */
export type VolumeVoxels = {
  dimensions: Point3;
  getAtIndex(index: number): unknown;
  getCompleteScalarDataArray?(): ArrayLike<number>;
  _getSliceData?(args: {
    sliceIndex: number;
    slicePlane: number;
  }): PixelDataTypedArray | undefined;
  _getSliceView?(sliceIndex: number): PixelDataTypedArray | undefined;
  /** Gives null for a slice without an image. */
  _getSliceReader?(sliceIndex: number): unknown;
  /** Only a 4D volume has these two. */
  getCurrentDimensionGroupNumber?(): number;
  getDimensionGroupVoxelManager?(
    dimensionGroupNumber: number
  ): VolumeVoxels | undefined;
};

/** Gives a k slice by its number, and nothing for one without an image. */
export type SliceReader = (k: number) => PixelDataTypedArray | undefined;

const pixelsPerSlice = ({ dimensions: [columns, rows] }: VolumeVoxels) =>
  columns * rows;

/** @internal Whether the image of a k slice is in the cache. */
export function hasSlice(voxelManager: VolumeVoxels, k: number): boolean {
  if (voxelManager._getSliceReader) {
    return voxelManager._getSliceReader(k) !== null;
  }

  // Any other voxel manager shows it by its voxels only.
  const firstVoxel = voxelManager.getAtIndex(k * pixelsPerSlice(voxelManager));

  return (firstVoxel ?? null) !== null;
}

/**
 * @internal Reads the k slices of a volume one by one. Each has the values of
 * its part of `getCompleteScalarDataArray`, which copies the whole volume. Those
 * of a 4D volume are of the phase on display when the reader is made.
 * Read only: a slice can be the stored image itself.
 */
export function createSliceReader(volume: VolumeVoxels): SliceReader {
  // Only the voxels of one phase tell how its images store a slice.
  const voxelManager =
    volume.getDimensionGroupVoxelManager?.(
      volume.getCurrentDimensionGroupNumber()
    ) ?? volume;
  const size = pixelsPerSlice(voxelManager);
  let whole: PixelDataTypedArray;

  return (k) => {
    const slice =
      voxelManager._getSliceView?.(k) ??
      // An image without an array of its own, such as one of run lengths.
      voxelManager._getSliceData?.({ sliceIndex: k, slicePlane: 2 });

    if (slice?.length === size) {
      return slice;
    }
    if (voxelManager._getSliceReader?.(k) === null) {
      return;
    }

    // Images in colour, or a volume that gives its voxels only all at once, and
    // none before the first image.
    whole ??= voxelManager.getCompleteScalarDataArray() as PixelDataTypedArray;

    return whole.length ? whole.subarray(k * size, (k + 1) * size) : undefined;
  };
}
