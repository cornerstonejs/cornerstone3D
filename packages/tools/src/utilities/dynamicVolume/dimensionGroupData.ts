import { cache, Enums, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

type DimensionGroupOptions = {
  dimensionGroupNumbers?: number[];
  /** @deprecated Use dimensionGroupNumbers instead */
  frameNumbers?: number[];
};

type GroupScalarData = {
  getDimensionGroupScalarData(
    dimensionGroupNumber: number
  ): ArrayLike<number> | undefined;
};

const log = utilities.logger.toolsLog.getLogger(
  'utilities.dynamicVolume.dimensionGroupData'
);

/**
 * The dimension groups (1-based) that a calculation over time asks for: all of
 * them by default.
 *
 * @throws RangeError for a group that the volume does not have
 */
export function getRequestedDimensionGroups(
  volume: Types.IDynamicImageVolume,
  { dimensionGroupNumbers, frameNumbers }: DimensionGroupOptions
): number[] {
  const { numDimensionGroups } = volume;

  if (frameNumbers) {
    log.warn(
      'Warning: frameNumbers parameter is deprecated. Please use dimensionGroupNumbers instead.'
    );
  }

  const requested =
    dimensionGroupNumbers ||
    frameNumbers ||
    Array.from({ length: numDimensionGroups }, (_, i) => i + 1);

  for (const group of requested) {
    if (!Number.isInteger(group) || group < 1 || group > numDimensionGroups) {
      throw new RangeError(
        `Dimension group ${group} does not exist: the volume has the groups 1 to ${numDimensionGroups}`
      );
    }
  }

  return requested;
}

/**
 * Refuses dimension groups that do not hold the final voxels of these slices. A
 * slice that is still to come, or that failed, reads as 0 or as no number, and a
 * reduced image as other values, so a result over time would be wrong and not
 * look it.
 *
 * @param slices - The slice indices that are read, all by default
 * @throws Error that names the first such group
 */
export function requireDimensionGroupData(
  volume: Types.IDynamicImageVolume,
  dimensionGroups: number[],
  slices?: Iterable<number>
): void {
  for (const group of dimensionGroups) {
    const imageIds =
      volume.getDimensionGroupSliceImageIds?.(group) ??
      volume.getDimensionGroupImageIds?.(group);

    if (!imageIds?.length) {
      requireScalarData(volume, group);
      continue;
    }

    const read = [
      ...(slices ?? Array.from({ length: volume.dimensions[2] }, (_, k) => k)),
    ];
    const absent = read.filter((k) => !imageIds[k]);
    const missing = read.filter(
      (k) =>
        imageIds[k] &&
        !cache.getImage(imageIds[k], Enums.ImageQualityStatus.FULL_RESOLUTION)
    );

    if (absent.length) {
      throw new Error(
        `Dimension group ${group} has no image of slice ${absent.join(', ')}, so it has no values there. Leave the group out.`
      );
    }

    if (missing.length) {
      throw new Error(
        `Dimension group ${group} is not fully loaded: ${missing.length} of ${read.length} slices are missing. Wait for DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED of the group, or leave it out.`
      );
    }
  }
}

/** A volume that names no images holds the voxels of its groups itself. */
function requireScalarData(
  { voxelManager }: Types.IDynamicImageVolume,
  group: number
): void {
  const data = (
    voxelManager as unknown as GroupScalarData
  ).getDimensionGroupScalarData(group);

  if (data?.length !== voxelManager.getScalarDataLength()) {
    throw new Error(`Dimension group ${group} has no voxels`);
  }
}
