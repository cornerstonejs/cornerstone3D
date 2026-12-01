import { utilities } from '@cornerstonejs/core';
import { getDynamicVolumeInfo } from '@cornerstonejs/core/utilities';

export function groupsOf(imageIds: string[]) {
  const { isDynamicVolume, dimensionGroups: timePoints } =
    utilities.getDynamicVolumeInfo(imageIds);

  return isDynamicVolume ? timePoints : [imageIds];
}

export function middleGroup(imageIds: string[]) {
  const info = getDynamicVolumeInfo(imageIds);
  const groups = info.dimensionGroups;

  return info.isDynamicVolume ? groups[Math.floor(groups.length / 2)] : [];
}

export function countGroups(imageIds: string[]) {
  return utilities.getDynamicVolumeInfo(imageIds).dimensionGroups.length;
}

export function firstGroup(imageIds: string[]) {
  const { dimensionGroups: groups = [] } = utilities.getDynamicVolumeInfo(imageIds);

  return groups[0];
}

export function voxelManagerOf(
  imageIdGroups: string[][],
  dimensions: [number, number, number]
) {
  return utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
    imageIdGroups,
    dimensions,
  });
}
