import {
  init as csRenderInit,
  getConfiguration,
  utilities,
} from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';
import * as coreUtilities from '@cornerstonejs/core/utilities';
import * as hydration from '@cornerstonejs/tools/utilities/annotationHydration';

export { getCurrentSliceData as getCurrentVolumeViewportSlice } from '@cornerstonejs/core/utilities';
export { getClosestSourceImageId as closestImage } from '@cornerstonejs/tools/utilities/annotationHydration';

const strictZSpacingForVolumeViewport = true;
const rendering = { strictZSpacingForVolumeViewport: false };
let later = { rendering: { strictZSpacingForVolumeViewport: false } };

export function start(name: string) {
  csRenderInit({ rendering: { strictSliceSpacing: strictZSpacingForVolumeViewport } });
  csRenderInit({
    rendering: {
      strictSliceSpacing: false,
      strictZSpacingForVolumeViewport: true,
    },
  });
  csRenderInit({ rendering: { 'strictSliceSpacing': true } });
  csRenderInit({ rendering });
  csRenderInit(later);
  later = { rendering: {} };

  getConfiguration().rendering['strictZSpacingForVolumeViewport'] = false;

  const { getCurrentSliceData: slice, ...others } = utilities;
  const { [name]: picked } = toolsUtilities;

  return [
    getConfiguration().rendering.strictZSpacingForVolumeViewport,
    utilities['getCurrentSliceData'],
    utilities[name],
    toolsUtilities[`getClosest${name}`],
    coreUtilities.getViewportsWithSameVolumes,
    hydration.getClosestSourceImageId,
    slice,
    others,
    picked,
  ];
}

export function shadowed(utilities: { getCurrentVolumeViewportSlice(): void }) {
  return utilities.getCurrentVolumeViewportSlice();
}
