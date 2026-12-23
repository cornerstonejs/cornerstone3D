import { getConfig, setConfig } from '../../config';
import { clearHover } from '../../display/draft';
import {
  checkOverwriteMode,
  getOverwriteMode,
  type OverwriteMode,
} from '../../utilities/segmentation/overwritePolicy';
import { outsideBatch } from '../batchScope';

export { getOverwriteMode };

/**
 * Choose which other segments the next edits may take voxels from, for example
 * for an "Allow overlap" button. It replaces the mode that `init` got, for
 * every tool and every `modifySegment` without an `overwriteMode` of its own.
 *
 * Work that has already begun keeps its mode: a stroke from the press to the
 * release, a running calculation, and a preview until Accept or Reject, also
 * after Undo and Redo. Locked segments keep their voxels in every mode.
 *
 * @throws RangeError for another value. The mode then stays as it was.
 */
export function setOverwriteMode(mode: OverwriteMode): void {
  outsideBatch();
  checkOverwriteMode(mode);
  if (mode === getOverwriteMode()) return;
  const config = getConfig();
  // The application owns the object that it gave to `init`, so replace it here.
  setConfig({
    ...config,
    segmentation: { ...config.segmentation, overwriteMode: mode },
  });
  // A hover shows what a click would have done under the old mode.
  clearHover();
}
