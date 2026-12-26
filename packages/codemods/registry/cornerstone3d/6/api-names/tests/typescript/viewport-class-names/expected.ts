import { init, setConfiguration, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import * as cornerstone from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { getCurrentSliceData as getCurrentVolumeViewportSlice } from '@cornerstonejs/core/utilities';
import getVolumeViewportsContainingSameVolumes from '@cornerstonejs/core/utilities/getViewportsWithSameVolumes';
import { getCurrentSliceData as sliceOf } from '@cornerstonejs/core/utilities/getCurrentSliceData';
import { getClosestSourceImageId as getClosestImageIdForStackViewport } from '@cornerstonejs/tools/utilities';

const { getViewportsWithSameVolumes: sameVolumes } = utilities;
const { getClosestSourceImageId: closestImageId } = toolsUtilities;

const configuration: Types.Cornerstone3DConfig = {
  rendering: { strictSliceSpacing: false },
};

export function start() {
  init({
    rendering: { strictSliceSpacing: false, sliceStepMeasure: 'l2' },
  });
  setConfiguration({
    ...cornerstone.getConfiguration(),
    rendering: {
      ...cornerstone.getConfiguration().rendering,
      strictSliceSpacing: true,
    },
  });

  return configuration;
}

export function read(viewport, point, normal) {
  return [
    utilities.getCurrentSliceData(viewport).scalarData,
    cornerstone.utilities.getCurrentSliceData(viewport),
    getCurrentVolumeViewportSlice(viewport),
    sliceOf(viewport),
    utilities.getViewportsWithSameVolumes(viewport, 'engine'),
    sameVolumes(viewport),
    getVolumeViewportsContainingSameVolumes(viewport),
    toolsUtilities.getClosestSourceImageId(viewport, point, normal),
    cornerstoneTools.utilities.getClosestSourceImageId(
      viewport,
      point,
      normal
    ),
    getClosestImageIdForStackViewport(viewport, point, normal),
    closestImageId(viewport, point, normal),
  ];
}
