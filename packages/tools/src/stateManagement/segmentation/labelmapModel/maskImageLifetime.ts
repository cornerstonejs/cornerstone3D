import { cache, utilities } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapLayer,
  LabelmapSegmentationData,
} from '../../../types/LabelmapTypes';
import { onDetach, segmentationEntries } from '../../records';
import { getDynamicLabelmapImageIds } from './dynamicLabelmapVolume';
import { mergedImageIds } from './mergedLabelmap';
import { isPrivateLabelmap } from './normalizeLabelmapSegmentationData';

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

/** The images of a layer, in every phase of a 4D labelmap. */
function layerImageIds(
  layer: LabelmapLayer | LabelmapSegmentationData | undefined
): string[] {
  const volume = layer?.volumeId && cache.getVolume(layer.volumeId);

  return [
    ...(layer?.imageIds ?? []),
    ...(volume
      ? (getDynamicLabelmapImageIds(volume) ?? volume.imageIds ?? [])
      : []),
  ];
}

function maskImageIds(segmentation: Segmentation): string[] {
  const { data, layers } = labelmapsOf(segmentation);

  return [data, ...layers].flatMap(layerImageIds);
}

/**
 * The volumes that the library made for a segmentation: the 3D view over the
 * images of a layer, and the volume of a layer that an edit split off, whose
 * id is the id of the layer. The volume that an application gave is its own.
 */
function ownVolumeIds(segmentation: Segmentation): string[] {
  return labelmapsOf(segmentation).layers.flatMap(layerVolumeIds);
}

function layerVolumeIds({
  labelmapId,
  geometryVolumeId,
  volumeId,
}: LabelmapLayer): string[] {
  return [
    ...(geometryVolumeId ? [geometryVolumeId] : []),
    ...(volumeId && volumeId === labelmapId ? [volumeId] : []),
  ];
}

// The layers that edits took out of a segmentation. Only the steps in history
// hold them, to bring them back.
const removedLayers = new Map<string, Set<WeakRef<LabelmapLayer>>>();

/** Keeps the images of a layer in the cache as long as Undo or Redo can
 * register the layer again. */
export function keepRemovedLayer(segmentationId: string, layer: LabelmapLayer) {
  const layers = removedLayers.get(segmentationId) ?? new Set();
  removedLayers.set(segmentationId, layers);
  for (const ref of layers) {
    const known = ref.deref();
    if (!known || known === layer) layers.delete(ref);
  }
  layers.add(new WeakRef(layer));
}

const layersOf = (segmentationId: string) =>
  [...(removedLayers.get(segmentationId) ?? [])].flatMap(
    (ref) => ref.deref() ?? []
  );

const masks = () =>
  Array.from(segmentationEntries(), (entry) => entry.data() as Segmentation);

/** Keeps the images of every segmentation in the cache. Returns the undo. */
export function retainMaskImages(): () => void {
  return cache.addImageRetainer(() => [
    ...masks().flatMap(maskImageIds),
    ...[...removedLayers.keys()].flatMap(layersOf).flatMap(layerImageIds),
  ]);
}

/**
 * An application replaced the labelmap of a segmentation. The volumes and the
 * layers that the library made for the former one have no other owner. The
 * images of the application stay.
 */
export function releaseReplacedLabelmap(before: Segmentation): void {
  const { segmentationId } = before;
  const { layers } = labelmapsOf(before);
  const now = new Set(masks().flatMap(maskImageIds));
  const own = layers.filter(({ labelmapId }) =>
    isPrivateLabelmap(segmentationId, labelmapId)
  );
  cache.releaseImages(
    own.flatMap(layerImageIds).filter((imageId) => !now.has(imageId))
  );
  retireMaskVolumes(ownVolumeIds(before), layers.flatMap(mergedImageIds));
}

// The volumes of removed segmentations that a viewport may still draw, and the
// images that the library made for masks that nobody can ask for again.
const retiredVolumeIds = new Set<string>();
const retiredImageIds = new Set<string>();

/**
 * Removes a mask that the library made of another representation: its volumes
 * once no viewport draws them, and then its images. The application never had
 * them, so they do not wait for the cache to need the space.
 */
export function retireMaskVolumes(
  volumeIds: string[],
  imageIds: string[]
): void {
  cache.releaseImages(imageIds);
  volumeIds.forEach((id) => retiredVolumeIds.add(id));
  imageIds.forEach((id) => retiredImageIds.add(id));
  removeRetiredMaskVolumes();
}

/**
 * Removes the volumes that the library made for segmentations that are gone.
 * A viewport drops a removed segmentation in its next frame, and it must not
 * lose the volume before, so it calls this again after that.
 */
export function removeRetiredMaskVolumes(): void {
  if (!retiredVolumeIds.size && !retiredImageIds.size) {
    return;
  }

  // A mask can take a volume again that it had left before.
  const inUse = new Set(
    masks().flatMap((mask) => [
      ...ownVolumeIds(mask),
      ...labelmapsOf(mask).layers.flatMap(({ volumeId }) => volumeId ?? []),
    ])
  );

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

  // A viewport that still draws one of the volumes reads the images.
  if (retiredVolumeIds.size || !retiredImageIds.size) {
    return;
  }

  const held = new Set(masks().flatMap(maskImageIds));

  for (const imageId of retiredImageIds) {
    if (!held.has(imageId) && cache.getImageLoadObject(imageId)) {
      try {
        cache.removeImageLoadObject(imageId);
      } catch {
        // A volume of the application has it. The image goes after that volume.
      }
    }
  }
  retiredImageIds.clear();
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
  const removed = layersOf(target.segmentationId);
  removedLayers.delete(target.segmentationId);

  cache.releaseImages(maskImageIds(segmentation));
  retireMaskVolumes(
    [...ownVolumeIds(segmentation), ...removed.flatMap(layerVolumeIds)],
    labelmapsOf(segmentation).layers.flatMap(mergedImageIds)
  );
});
