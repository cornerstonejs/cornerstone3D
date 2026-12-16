import { triggerEvent, eventTarget } from '@cornerstonejs/core';

import { segmentationEntry } from '../../records';
import { invalidateGeneratedSurfaces } from '../generatedSurfaces';
import { Events } from '../../../enums';
import type { SegmentationDataModifiedEventDetail } from '../../../types/EventTypes';
import { setSegmentationDirty } from '../../../utilities/segmentation/utilities';
import { getDynamicLabelmapDimensionGroupForSegmentation } from '../labelmapModel/dynamicLabelmapVolume';

/**
 * Trigger an event that a segmentation data has been modified
 * @param segmentationId - The Id of segmentation
 * @param options.voxelsUnchanged - the event announces a new view of the
 * segmentation and no voxel changed, so labelmap volumes skip re-reducing
 * @param options.dimensionGroupNumber - the dimension group of the change. The
 * default for a 4D labelmap is the dimension group that the labelmap shows.
 */
export function triggerSegmentationDataModified(
  segmentationId: string,
  modifiedSlicesToUse?: number[],
  segmentIndex?: number,
  {
    voxelsUnchanged,
    skippedVoxelCount,
    dimensionGroupNumber = getDynamicLabelmapDimensionGroupForSegmentation(
      segmentationId
    ),
  }: {
    voxelsUnchanged?: boolean;
    dimensionGroupNumber?: number;
    skippedVoxelCount?: number;
  } = {}
): void {
  const entry = segmentationEntry(segmentationId);
  if (entry && !voxelsUnchanged) {
    entry.revision++;
    invalidateGeneratedSurfaces(entry, dimensionGroupNumber);
  }
  const eventDetail: SegmentationDataModifiedEventDetail = {
    segmentationId,
    modifiedSlicesToUse,
    segmentIndex,
    ...(skippedVoxelCount ? { skippedVoxelCount } : {}),
    ...(voxelsUnchanged ? { voxelsUnchanged } : {}),
    ...(dimensionGroupNumber ? { dimensionGroupNumber } : {}),
  };

  notifySegmentationDataModified(eventDetail);
}

/** @internal Playback changes what the labelmap shows without editing a phase.
 * Preserve the existing event and refresh the statistics for the new group. */
export function notifySegmentationDataModified(
  eventDetail: SegmentationDataModifiedEventDetail
) {
  setSegmentationDirty(eventDetail.segmentationId);

  triggerEvent(eventTarget, Events.SEGMENTATION_DATA_MODIFIED, eventDetail);
}
