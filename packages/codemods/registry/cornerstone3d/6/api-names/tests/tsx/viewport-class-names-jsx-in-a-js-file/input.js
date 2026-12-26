import React from 'react';
import { init, utilities } from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';

init({ rendering: { strictZSpacingForVolumeViewport: false } });

export function SliceSize({ viewport, point, normal }) {
  const { width, height } = utilities.getCurrentVolumeViewportSlice(viewport);
  const panes = utilities.getVolumeViewportsContainingSameVolumes(viewport);
  const imageId = toolsUtilities.getClosestImageIdForStackViewport(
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
