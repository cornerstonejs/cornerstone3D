import { init } from './app/init';
import { utilities } from '@ohif/core';
import { setConfiguration } from './settings';

const ownUtilities = {
  getCurrentVolumeViewportSlice: (viewport: unknown) => viewport,
  getVolumeViewportsContainingSameVolumes: (viewport: unknown) => [viewport],
  getClosestImageIdForStackViewport: () => 'image',
};

export function start(viewport: unknown) {
  init({ rendering: { strictZSpacingForVolumeViewport: false } });
  setConfiguration({ rendering: { strictZSpacingForVolumeViewport: true } });

  return [
    ownUtilities.getCurrentVolumeViewportSlice(viewport),
    ownUtilities.getVolumeViewportsContainingSameVolumes(viewport),
    ownUtilities.getClosestImageIdForStackViewport(),
    utilities.getCurrentVolumeViewportSlice(viewport),
    utilities['getVolumeViewportsContainingSameVolumes'](viewport),
  ];
}
