import type { Types } from '@cornerstonejs/core';
import { cache } from '@cornerstonejs/core';
import { getSegmentation } from '../getSegmentation';
import { ensureLabelmapState, syncLegacyLabelmapData } from '../labelmapModel';
import { triggerSegmentationModified } from '../triggerSegmentationEvents';
import { guard, segmentationEntry } from '../../records';
import { getDynamicLabelmapImageIds } from '../labelmapModel/dynamicLabelmapVolume';
import { retireMaskVolumes } from '../labelmapModel/maskImageLifetime';

/** The labelmap images of a volume; every dimension group of a 4D labelmap. */
function getStackImageIds(segmentationVolume: Types.IImageVolume): string[] {
  return (
    getDynamicLabelmapImageIds(segmentationVolume) ??
    segmentationVolume.imageIds
  );
}

/**
 * Returns data and changes nothing: the labelmap images of a labelmap
 * volume in the cache, those of every dimension group for a 4D labelmap.
 *
 * @param args.volumeId - The id of the labelmap volume in the cache.
 * @returns The image ids of the labelmap.
 */
export async function computeStackLabelmapFromVolume({
  volumeId,
}: {
  volumeId: string;
}): Promise<{ imageIds: string[] }> {
  const segmentationVolume = cache.getVolume(volumeId) as Types.IImageVolume;

  return { imageIds: getStackImageIds(segmentationVolume) };
}

/**
 * Changes the state of a segmentation: its primary labelmap, given as a
 * volume, also gets the list of the images of the volume, those of every
 * dimension group for a 4D labelmap, and `SEGMENTATION_MODIFIED` fires. With
 * `options.removeOriginal` the layer also drops the volume, is stored as
 * images from then on, and the volume leaves the cache as soon as no viewport
 * draws it. Other layers stay as they are.
 *
 * An application does not need it when a viewport changes plane or render
 * backend: a viewport draws and edits a labelmap given as images or as a
 * volume, on any plane and backend.
 *
 * @param args.segmentationId - The segmentation.
 * @param args.options.removeOriginal - Whether the layer drops its volume.
 * @returns Whether it changed the segmentation. False, with the
 *   segmentation unchanged, when it does not exist or refuses the change,
 *   or when its primary labelmap has no volume in the cache or the volume
 *   has no images.
 */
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
    // A viewport can draw the volume until its next frame.
    retireMaskVolumes([volumeId], []);
  }
  syncLegacyLabelmapData(segmentation);
  entry.revision++;
  triggerSegmentationModified(segmentationId);
  return true;
}
