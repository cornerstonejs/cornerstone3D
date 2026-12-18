import {
  init as csRenderInit,
  getConfiguration,
  utilities,
} from '@cornerstonejs/core';
import { utilities as toolsUtilities } from '@cornerstonejs/tools';
import * as coreUtilities from '@cornerstonejs/core/utilities';
import * as hydration from '@cornerstonejs/tools/utilities/annotationHydration';

export { getCurrentVolumeViewportSlice } from '@cornerstonejs/core/utilities';
export { getClosestImageIdForStackViewport as closestImage } from '@cornerstonejs/tools/utilities/annotationHydration';

const strictZSpacingForVolumeViewport = true;
const rendering = { strictZSpacingForVolumeViewport: false };
let later = { rendering: { strictZSpacingForVolumeViewport: false } };

export function start(name: string) {
  csRenderInit({ rendering: { strictZSpacingForVolumeViewport } });
  csRenderInit({
    rendering: {
      strictSliceSpacing: false,
      strictZSpacingForVolumeViewport: true,
    },
  });
  csRenderInit({ rendering: { 'strictZSpacingForVolumeViewport': true } });
  csRenderInit({ rendering });
  csRenderInit(later);
  later = { rendering: {} };

  getConfiguration().rendering['strictZSpacingForVolumeViewport'] = false;

  const { getCurrentVolumeViewportSlice: slice, ...others } = utilities;
  const { [name]: picked } = toolsUtilities;

  return [
    getConfiguration().rendering.strictZSpacingForVolumeViewport,
    utilities['getCurrentVolumeViewportSlice'],
    utilities[name],
    toolsUtilities[`getClosest${name}`],
    coreUtilities.getVolumeViewportsContainingSameVolumes,
    hydration.getClosestImageIdForStackViewport,
    slice,
    others,
    picked,
  ];
}

export function shadowed(utilities: { getCurrentVolumeViewportSlice(): void }) {
  return utilities.getCurrentVolumeViewportSlice();
}
