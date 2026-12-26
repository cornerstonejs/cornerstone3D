import { getCurrentSliceData } from './getCurrentSliceData';

/**
 * @deprecated Use `utilities.getCurrentSliceData`, the same function under
 * its 6.0 name. 6.x keeps this 5.x name.
 */
const getCurrentVolumeViewportSlice = getCurrentSliceData;

export {
  getCurrentVolumeViewportSlice as default,
  getCurrentVolumeViewportSlice,
};
