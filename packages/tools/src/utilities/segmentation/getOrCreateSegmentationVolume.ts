import { cache, utilities, type Types } from '@cornerstonejs/core';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import {
  getLabelmap,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
  resolveLabelmapForSegment,
} from '../../stateManagement/segmentation/labelmapModel';
import { oneImagePerSource } from '../../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import { splitLabelmapFrames } from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';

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
  return layer && volumeOfLayer(mask, layer);
}

/** The volume over the images of one layer, or the one that stores it. A view
 * over images costs no voxels. Undefined for images that are not one regular
 * grid, because no volume has their slices in the right place. */
export function volumeOfLayer(
  mask: Segmentation,
  layer: LabelmapLayer
): Types.IImageVolume | undefined {
  const dynamic = getOrCreateDynamicLabelmapVolume(mask, layer);
  if (dynamic) return dynamic;
  const id = layer.volumeId ?? layer.geometryVolumeId;
  if (id && cache.getVolume(id)) return getOrCreateLabelmapVolume(layer);
  if (!layer.imageIds?.length) return;
  // The answer must not depend on whether a pane has drawn the mask before.
  const frames = oneImagePerSource(layer);
  if (!frames) return;
  if (
    !splitLabelmapFrames(frames) &&
    !utilities.isRegularVolumeGrid(frames.imageIds)
  )
    return;
  return getOrCreateLabelmapVolume(layer);
}
