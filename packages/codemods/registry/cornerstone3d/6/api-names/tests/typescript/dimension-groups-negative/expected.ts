import { utilities } from '@cornerstonejs/core';

function getDynamicVolumeInfo(imageIds: string[]) {
  return { isDynamicVolume: false, timePoints: [imageIds] };
}

const study = { timePoints: [['a'], ['b']], timePoint: 1 };

export function groupsOfStudy(imageIds: string[]) {
  const { timePoints } = getDynamicVolumeInfo(imageIds);
  const timePoint = study.timePoint;

  return [timePoints, study.timePoints, timePoint];
}

export function groupsOfVolume(imageIds: string[]) {
  const { dimensionGroups } = utilities.getDynamicVolumeInfo(imageIds);

  return dimensionGroups;
}
