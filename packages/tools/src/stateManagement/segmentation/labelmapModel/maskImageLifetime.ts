import { cache, utilities } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapLayer,
  LabelmapSegmentationData,
} from '../../../types/LabelmapTypes';
import { onDetach, segmentationEntries } from '../../records';
import { getDynamicLabelmapImageIds } from './dynamicLabelmapVolume';

/**
 * No loader can bring the voxels of a mask back, so its images stay in the
 * cache until the application removes the segmentation. The cache asks for the
 * images when it needs room, so an edit that adds or replaces a layer reports
 * nothing here.
 */

function labelmapsOf(segmentation: Segmentation): {
  data?: LabelmapSegmentationData;
  layers: LabelmapLayer[];
} {
  const data = segmentation?.representationData?.Labelmap;

  return { data, layers: Object.values(data?.labelmaps ?? {}) };
}

/** The images of every layer, and of every phase of a 4D labelmap. */
function maskImageIds(segmentation: Segmentation): string[] {
  const { data, layers } = labelmapsOf(segmentation);

  return [data, ...layers].flatMap((layer) => {
    const volume = layer?.volumeId && cache.getVolume(layer.volumeId);

    return [
      ...(layer?.imageIds ?? []),
      ...(volume
        ? (getDynamicLabelmapImageIds(volume) ?? volume.imageIds ?? [])
        : []),
    ];
  });
}

/**
 * The volumes that the library made for a segmentation: the 3D view over the
 * images of a layer, and the volume of a layer that an edit split off, whose
 * id is the id of the layer. The volume that an application gave is its own.
 */
function ownVolumeIds(segmentation: Segmentation): string[] {
  return labelmapsOf(segmentation).layers.flatMap(
    ({ labelmapId, geometryVolumeId, volumeId }) => [
      ...(geometryVolumeId ? [geometryVolumeId] : []),
      ...(volumeId && volumeId === labelmapId ? [volumeId] : []),
    ]
  );
}

const masks = () =>
  Array.from(segmentationEntries(), (entry) => entry.data() as Segmentation);

/** Keeps the images of every segmentation in the cache. Returns the undo. */
export function retainMaskImages(): () => void {
  return cache.addImageRetainer(() => masks().flatMap(maskImageIds));
}

// The volumes of removed segmentations that a viewport may still draw.
const retiredVolumeIds = new Set<string>();

/**
 * Removes the volumes that the library made for segmentations that are gone.
 * A viewport drops a removed segmentation in its next frame, and it must not
 * lose the volume before, so it calls this again after that.
 */
export function removeRetiredMaskVolumes(): void {
  if (!retiredVolumeIds.size) {
    return;
  }

  const inUse = new Set(masks().flatMap(ownVolumeIds));

  for (const volumeId of retiredVolumeIds) {
    if (
      !inUse.has(volumeId) &&
      utilities.getViewportsWithVolumeId(volumeId).length
    ) {
      continue;
    }

    retiredVolumeIds.delete(volumeId);

    if (!inUse.has(volumeId) && cache.getVolume(volumeId)) {
      cache.removeVolumeLoadObject(volumeId);
    }
  }
}

onDetach(({ target, value }, remember) => {
  if (
    remember ||
    !target.segmentationId ||
    target.segmentIndex !== undefined ||
    !value
  ) {
    return;
  }

  const segmentation = value as Segmentation;

  cache.releaseImages(maskImageIds(segmentation));
  ownVolumeIds(segmentation).forEach((id) => retiredVolumeIds.add(id));
  removeRetiredMaskVolumes();
});
