import { createSynchronizer } from '../../store/SynchronizerManager';
import { Enums } from '@cornerstonejs/core';
import zoomPanSyncCallback from '../callbacks/zoomPanSyncCallback';
import type Synchronizer from '../../store/SynchronizerManager/Synchronizer';
import type { ISynchronizerEventHandler } from '../../types';

const { CAMERA_MODIFIED, NEW_IMAGE } = Enums.Events;

/**
 * A helper that creates a new `Synchronizer` which listens to the `CAMERA_MODIFIED`
 * rendering event, and to `NEW_IMAGE` for a stack that scrolls, and calls the
 * `zoomPanSyncCallback`.
 *
 * @param synchronizerName - The name of the synchronizer.
 * @returns A new `Synchronizer` instance.
 */
export default function createZoomPanSynchronizer(
  synchronizerName: string
): Synchronizer {
  const zoomPanSynchronizer = createSynchronizer(
    synchronizerName,
    CAMERA_MODIFIED,
    zoomPanSyncCallback as ISynchronizerEventHandler,
    { auxiliaryEvents: [{ name: NEW_IMAGE }] }
  );

  return zoomPanSynchronizer;
}
