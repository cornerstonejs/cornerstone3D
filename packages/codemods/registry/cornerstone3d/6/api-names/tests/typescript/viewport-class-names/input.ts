import { init, setConfiguration, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import * as cornerstone from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { getCurrentVolumeViewportSlice } from '@cornerstonejs/core/utilities';
import getVolumeViewportsContainingSameVolumes from '@cornerstonejs/core/utilities/getVolumeViewportsContainingSameVolumes';
import { getCurrentVolumeViewportSlice as sliceOf } from '@cornerstonejs/core/utilities/getCurrentVolumeViewportSlice';
import { getClosestImageIdForStackViewport } from '@cornerstonejs/tools/utilities';

const { getVolumeViewportsContainingSameVolumes: sameVolumes } = utilities;
const { getClosestImageIdForStackViewport: closestImageId } = toolsUtilities;

const configuration: Types.Cornerstone3DConfig = {
  rendering: { strictZSpacingForVolumeViewport: false },
};

export function start() {
  init({
    rendering: { strictZSpacingForVolumeViewport: false, sliceStepMeasure: 'l2' },
  });
  setConfiguration({
    ...cornerstone.getConfiguration(),
    rendering: {
      ...cornerstone.getConfiguration().rendering,
      strictZSpacingForVolumeViewport: true,
    },
  });

  return configuration;
}

export function read(viewport, point, normal) {
  return [
    utilities.getCurrentVolumeViewportSlice(viewport).scalarData,
    cornerstone.utilities.getCurrentVolumeViewportSlice(viewport),
    getCurrentVolumeViewportSlice(viewport),
    sliceOf(viewport),
    utilities.getVolumeViewportsContainingSameVolumes(viewport, 'engine'),
    sameVolumes(viewport),
    getVolumeViewportsContainingSameVolumes(viewport),
    toolsUtilities.getClosestImageIdForStackViewport(viewport, point, normal),
    cornerstoneTools.utilities.getClosestImageIdForStackViewport(
      viewport,
      point,
      normal
    ),
    getClosestImageIdForStackViewport(viewport, point, normal),
    closestImageId(viewport, point, normal),
  ];
}
