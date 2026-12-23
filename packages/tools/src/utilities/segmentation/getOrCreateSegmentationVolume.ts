import { cache, utilities, type Types } from '@cornerstonejs/core';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import {
  getLabelmap,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import { oneImagePerSource } from '../../stateManagement/segmentation/labelmapModel/mergedLabelmap';

/** Share one geometry volume per layer between rendering, statistics and edits. */
export default function getOrCreateSegmentationVolume(
  segmentationId: string,
  segmentIndex?: number
): Types.IImageVolume | undefined {
  const mask = getSegmentation(segmentationId);
  if (!mask?.representationData.Labelmap) return;
  const layer = segmentIndex
    ? resolveLabelmapForSegment(mask, segmentIndex)
    : getLabelmap(mask, mask.representationData.Labelmap.primaryLabelmapId);
  if (!layer) return;
  const dynamic = getOrCreateDynamicLabelmapVolume(mask, layer);
  if (dynamic) return dynamic;
  const id = layer.volumeId ?? layer.geometryVolumeId;
  if (id && cache.getVolume(id)) return getOrCreateLabelmapVolume(layer);
  if (!layer.imageIds?.length) return;
  // The answer must not depend on whether a pane has drawn the mask before.
  const imageIds = oneImagePerSource(layer)?.imageIds;
  if (!imageIds || !utilities.isRegularVolumeGrid(imageIds)) return;
  return getOrCreateLabelmapVolume(layer);
}
