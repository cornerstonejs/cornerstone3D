import { utilities } from '@cornerstonejs/core';

export function GroupCount({ imageIds }) {
  const { dimensionGroups: timePoints } = utilities.getDynamicVolumeInfo(imageIds);

  return <span>{timePoints.length}</span>;
}
