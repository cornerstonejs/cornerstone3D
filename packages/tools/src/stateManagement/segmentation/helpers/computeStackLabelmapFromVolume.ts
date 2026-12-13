import type { Types } from '@cornerstonejs/core';
import { cache } from '@cornerstonejs/core';
import { getSegmentation } from '../getSegmentation';
import { ensureLabelmapState, syncLegacyLabelmapData } from '../labelmapModel';
import { triggerSegmentationModified } from '../triggerSegmentationEvents';
import { guard, segmentationEntry } from '../../../display/targets';
import { getDynamicLabelmapImageIds } from '../labelmapModel/dynamicLabelmapVolume';

/** The labelmap images of a volume; every dimension group of a 4D labelmap. */
function getStackImageIds(segmentationVolume: Types.IImageVolume): string[] {
  return (
    getDynamicLabelmapImageIds(segmentationVolume) ??
    segmentationVolume.imageIds
  );
}

// This function is responsible for the conversion calculations
export async function computeStackLabelmapFromVolume({
  volumeId,
}: {
  volumeId: string;
}): Promise<{ imageIds: string[] }> {
  const segmentationVolume = cache.getVolume(volumeId) as Types.IImageVolume;

  return { imageIds: getStackImageIds(segmentationVolume) };
}

/** Expose every frame on the primary layer without changing other layers. */
export async function convertVolumeToStackLabelmap({
  segmentationId,
  options,
}: {
  segmentationId: string;
  options?: { removeOriginal?: boolean };
}): Promise<boolean> {
  const segmentation = getSegmentation(segmentationId);
  const entry = segmentationEntry(segmentationId);
  if (!segmentation || !entry || !guard(entry, true)) return false;
  const state = ensureLabelmapState(segmentation);
  const layer = state?.labelmaps[state.primaryLabelmapId];
  const volume = layer?.volumeId && cache.getVolume(layer.volumeId);
  if (!volume) return false;
  const imageIds = getStackImageIds(volume);
  if (!imageIds?.length) return false;
  layer.imageIds = imageIds.slice();
  if (options?.removeOriginal) {
    const { volumeId } = layer;
    delete layer.volumeId;
    layer.storageKind = 'stack';
    cache.removeVolumeLoadObject(volumeId);
  }
  syncLegacyLabelmapData(segmentation);
  entry.revision++;
  triggerSegmentationModified(segmentationId);
  return true;
}
