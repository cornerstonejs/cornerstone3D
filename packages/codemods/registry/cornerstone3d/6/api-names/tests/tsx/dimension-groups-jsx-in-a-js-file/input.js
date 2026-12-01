import { utilities } from '@cornerstonejs/core';

export function GroupCount({ imageIds }) {
  const { timePoints } = utilities.getDynamicVolumeInfo(imageIds);

  return <span>{timePoints.length}</span>;
}
