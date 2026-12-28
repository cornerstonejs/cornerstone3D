import React from 'react';
import { init, utilities } from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';

init({ rendering: { strictSliceSpacing: false } });

export function SliceSize({ viewport, point, normal }) {
  const { width, height } = utilities.getCurrentSliceData(viewport);
  const panes = utilities.getViewportsWithSameVolumes(viewport);
  const imageId = toolsUtilities.getClosestSourceImageId(
    viewport,
    point,
    normal
  );

  return (
    <span title={imageId}>
      {width} x {height} in {panes.length} panes
    </span>
  );
}
