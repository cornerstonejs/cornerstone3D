import { triggerEvent, eventTarget } from '@cornerstonejs/core';

import { segmentationEntry } from '../../records';
import { invalidateGeneratedSurfaces } from '../generatedSurfaces';
import { Events } from '../../../enums';
import type { SegmentationDataModifiedEventDetail } from '../../../types/EventTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { setSegmentationDirty } from '../../../utilities/segmentation/utilities';
import { getDynamicLabelmapDimensionGroupForSegmentation } from '../labelmapModel/dynamicLabelmapVolume';
import { noteReplacedVoxels } from '../labelmapModel/labelmapLayerStore';
import { noteReplacedImages } from '../labelmapModel/stackLabelmapImageReferences';

/**
 * Trigger an event that a segmentation data has been modified
 * @param segmentationId - The Id of segmentation
 * @param modifiedSlicesToUse - Zero-based spatial slices on the labelmap
 * grid, in volume order for the affected dimension group.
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
    const { Labelmap } = (entry.data() as Segmentation).representationData;
    for (const layer of Object.values(Labelmap?.labelmaps ?? {})) {
      noteReplacedImages(layer);
      noteReplacedVoxels(layer);
    }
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

// Only playback needs an immediate surface refresh. Whole-mask edits can
// carry identical public event details, including the dimension group.
const phaseChanges = new WeakSet<SegmentationDataModifiedEventDetail>();

/** @internal */
export function isPhaseChange(detail: SegmentationDataModifiedEventDetail) {
  return phaseChanges.has(detail);
}

/** @internal Announce the new phase without retiring the previous phase's mesh. */
export function notifyDimensionGroupChanged(
  detail: SegmentationDataModifiedEventDetail
) {
  phaseChanges.add(detail);
  notifySegmentationDataModified(detail);
}

function notifySegmentationDataModified(
  eventDetail: SegmentationDataModifiedEventDetail
) {
  setSegmentationDirty(eventDetail.segmentationId);

  triggerEvent(eventTarget, Events.SEGMENTATION_DATA_MODIFIED, eventDetail);
}
