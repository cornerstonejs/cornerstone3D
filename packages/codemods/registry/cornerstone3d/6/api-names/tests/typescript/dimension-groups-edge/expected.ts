import * as cornerstone from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

const { getDynamicVolumeInfo } = cornerstone.utilities;

export const displaySet: { info?: unknown } = {};

export function keep(imageIds: string[]) {
  displaySet.info = getDynamicVolumeInfo(imageIds);

  const { dimensionGroups: timePoints, ...rest } = cornerstone.utilities.getDynamicVolumeInfo(
    imageIds
  );
  const byKey = (getDynamicVolumeInfo(imageIds))['dimensionGroups'];

  return [timePoints, rest, byKey];
}

type DynamicVoxelManager = {
  setTimePoint(timePoint: number): void;
  getAtIndexAndTimePoint(index: number, timePoint: number): number;
  getCurrentTimePoint(): number;
};

export function frames(volume: Types.IImageVolume, index: number) {
  const voxelManager = volume.voxelManager as unknown as DynamicVoxelManager;

  voxelManager.setTimePoint(2);

  return [
    voxelManager.getAtIndexAndTimePoint(index, 0),
    voxelManager.getCurrentTimePoint(),
    (volume as unknown as { numTimePoints: number }).numTimePoints,
  ];
}
