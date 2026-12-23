import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  getPixelValueUnits,
  type pixelUnitsOptions,
} from '../utilities/getPixelValueUnits';
import { isSuvScaledImage } from '../utilities/suvFactor';
import { getSliceImageIds } from '../utilities/segmentation/volumeSlices';

/** Notes which slices of a volume a tool reads, and passes the voxels on. */
export function trackSlices<Voxel extends { pointIJK?: Types.Point3 }>(
  callback: (voxel: Voxel) => void
) {
  const slices = new Set<number>();

  return {
    slices,
    onSample(voxel: Voxel) {
      slices.add(voxel.pointIJK[2]);
      callback(voxel);
    },
  };
}

/**
 * The unit of the values that a tool read from a target, see
 * `getPixelValueUnits`.
 *
 * A PET volume says that it is in SUV only when all of its images are. Without
 * that, the images of the slices that the tool read decide. The unit is
 * `unknown` when they differ, because the values have none in common.
 *
 * @param slices - the slices of a volume that the values come from
 */
export function getMeasuredUnit(
  modality: string,
  imageId: string,
  options: pixelUnitsOptions,
  targetId: string,
  slices: ReadonlySet<number>
): string {
  if (modality === 'PT' && !options.isSuvScaled) {
    const [isInSuv, ...others] = new Set(
      getImageIdsOfSlices(targetId, slices).map(isImageInSuv)
    );

    if (others.length) return 'unknown';
    if (isInSuv) options = { isPreScaled: true, isSuvScaled: true };
  }

  return getPixelValueUnits(modality, imageId, options);
}

function getImageIdsOfSlices(
  targetId: string,
  slices: ReadonlySet<number>
): string[] {
  const volume =
    targetId.startsWith('volumeId:') &&
    cache.getVolume(utilities.getVolumeId(targetId));

  if (!volume) return [];

  const imageIds = getSliceImageIds(
    volume,
    utilities.getTargetDimensionGroup(targetId)
  );

  return [...slices].map((slice) => imageIds[slice]).filter(Boolean);
}

const isImageInSuv = (imageId: string) =>
  !!cache.getImage(imageId)?.preScale?.scaled && isSuvScaledImage(imageId);
