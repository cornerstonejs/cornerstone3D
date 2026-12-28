import { cache, volumeLoader, Enums, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapSegmentationData,
  LabelmapLayer,
} from '../../../types/LabelmapTypes';
import { ensureLabelmapState } from './normalizeLabelmapSegmentationData';
import {
  isReconstruction,
  reconstructionForViewport,
} from './labelmapReconstruction';
import { getIrregularLabelmapFrames, sameList } from './labelmapImageIdMapping';
import {
  createDynamicLabelmapVolume,
  getDynamicLabelmapGroups,
  isDynamicLabelmapVolume,
  renumberDynamicLabelmapVolume,
  setDynamicLabelmapVolumeId,
} from './dynamicLabelmapVolume';
import { splitLabelmapFrames } from './labelmapFrames';
import { keepRemovedLayer, retireMaskVolumes } from './maskImageLifetime';
import {
  drawThroughImages,
  hasSeveralImagesPerSource,
  mergedImageIds,
  mergedSources,
  oneImagePerSource,
} from './mergedLabelmap';

/** Marks a volume so GPU reduction uses foreground majority instead of average. */
function tagLabelmapVolume(
  volume: Types.IImageVolume | undefined
): Types.IImageVolume | undefined {
  if (volume) {
    volume.reductionStatistic = Enums.VoxelStatistics.ForegroundMajority;
  }

  return volume;
}

function getLabelmap(
  segmentation: Segmentation,
  labelmapId: string
): LabelmapLayer | undefined {
  return ensureLabelmapState(segmentation)?.labelmaps?.[labelmapId];
}

function getLabelmaps(segmentation: Segmentation): LabelmapLayer[] {
  const labelmapState = ensureLabelmapState(segmentation);
  if (!labelmapState) {
    return [];
  }

  return Object.values(labelmapState.labelmaps);
}

function registerLabelmap(
  segmentation: Segmentation,
  layer: LabelmapLayer
): void {
  const labelmapState = ensureLabelmapState(segmentation);
  if (!labelmapState) {
    return;
  }

  labelmapState.labelmaps[layer.labelmapId] = layer;
}

function removeLabelmap(segmentation: Segmentation, labelmapId: string): void {
  const labelmapState = ensureLabelmapState(segmentation);
  if (!labelmapState) {
    return;
  }

  const layer = labelmapState.labelmaps[labelmapId];
  // The layer is no part of the mask any more. Its images stay in the cache
  // while a step in history can register it again.
  if (layer) keepRemovedLayer(segmentation.segmentationId, layer);
  cache.releaseImages(layer?.imageIds ?? []);

  delete labelmapState.labelmaps[labelmapId];

  // A viewport draws the volume until its next frame, also after an undo. A
  // redo before that keeps it, and a later one makes it again.
  if (layer) {
    retireMaskVolumes(
      layer.geometryVolumeId ? [layer.geometryVolumeId] : [],
      mergedImageIds(layer)
    );
  }
}

// Layer names are local to a segmentation, while the volume cache is global.
function newGeometryId() {
  return 'labelmap-geometry:' + utilities.uuidv4();
}

type Made = {
  /** The images that the volume shows. */
  imageIds: readonly string[];
  /** The layer that lists them, when the mask has several for a slice. */
  merged?: LabelmapLayer;
  /** The volume took over as the storage of the layer. */
  onReplaced?: () => void;
};
const madeOf = new WeakMap<Types.IImageVolume, Made>();

/** The voxels behind each image at the last look, and how many images had
 * reached the cache by then. */
type Seen = { voxels: Map<string, WeakRef<object>>; generation?: number };
const seenBy = new WeakMap<Types.IImageVolume, Seen>();

/**
 * An image can come back under its ID with other voxels, as after a reload. The
 * volume remembers the former ones, and an edit through it would go there.
 */
function followImages(volume: Types.IImageVolume) {
  const generation = cache.getImageGeneration();
  const seen: Seen = seenBy.get(volume) ?? { voxels: new Map() };
  if (seen.generation === generation) return;
  seenBy.set(volume, seen);
  seen.generation = generation;
  const parts = isDynamicLabelmapVolume(volume)
    ? getDynamicLabelmapGroups(volume)
    : [volume];
  for (const { imageIds } of parts) {
    imageIds?.forEach((imageId, slice) => {
      const voxels = imageId && cache.getImage(imageId)?.voxelManager;
      if (!voxels) return;
      const known = seen.voxels.get(imageId);
      if (known?.deref() === voxels) return;
      seen.voxels.set(imageId, new WeakRef(voxels));
      if (known) volume.markFrameTexturesDirty(slice);
    });
  }
}

/** The data has changed. An application can also give an image other voxels in
 * place, which the cache does not notice. */
export function noteReplacedVoxels({
  volumeId,
  geometryVolumeId,
}: LabelmapLayer) {
  const id = volumeId ?? geometryVolumeId;
  const seen = id && seenBy.get(cache.getVolume(id));
  if (seen) seen.generation = undefined;
}

/** The library made this volume over these images. It is only a view. */
export function volumeOverImages(
  volume: Types.IImageVolume,
  imageIds: readonly string[],
  made?: Omit<Made, 'imageIds'>
) {
  madeOf.set(volume, { ...made, imageIds: [...imageIds] });
  followImages(volume);
}

/**
 * The cached volume of a layer. An application can add, remove or replace an
 * image of the layer. The volume over the former images then goes as soon as
 * no viewport draws it, and the layer gets a new one.
 */
export function cachedLabelmapVolume(
  layer: LabelmapLayer
): Types.IImageVolume | undefined {
  const { volumeId, geometryVolumeId } = layer;
  const id = volumeId ?? geometryVolumeId;
  const volume = id && cache.getVolume(id);
  const made = volume && madeOf.get(volume);
  if (!made) {
    if (volume) followImages(volume);
    return volume;
  }
  // The volume of a 4D mask takes new images and phases in place.
  if (
    !made.merged &&
    isDynamicLabelmapVolume(volume) &&
    splitLabelmapFrames(layer)
  ) {
    renumberDynamicLabelmapVolume(volume, layer);
    followImages(volume);
    return volume;
  }
  const frames = oneImagePerSource(layer);
  if (!frames || sameList(made.imageIds, frames.imageIds)) {
    followImages(volume);
    return volume;
  }
  if (volumeId) {
    delete layer.volumeId;
    layer.storageKind = 'stack';
    made.onReplaced?.();
  } else delete layer.geometryVolumeId;
  // The mask images belong to the application, also those that left the layer.
  retireMaskVolumes(
    [id],
    made.imageIds.filter((imageId) => mergedSources(imageId))
  );
}

function getOrCreateLabelmapVolume(
  layer: LabelmapLayer,
  viewport?: Types.IViewport
): Types.IImageVolume | undefined {
  const cachedVolume = cachedLabelmapVolume(layer);

  if (cachedVolume) {
    return tagLabelmapVolume(
      isReconstruction(cachedVolume)
        ? reconstructionForViewport(
            madeOf.get(cachedVolume)?.merged ?? layer,
            viewport,
            cachedVolume
          )
        : cachedVolume
    );
  }

  // The images of an application's volume are not a list to merge.
  const frames = layer.volumeId ? layer : oneImagePerSource(layer);

  if (!frames?.imageIds?.length) {
    return;
  }

  const volumeId = layer.volumeId ?? layer.geometryVolumeId ?? newGeometryId();

  if (!layer.volumeId) {
    layer.geometryVolumeId = volumeId;
  }

  const volume = createLabelmapVolume(volumeId, frames, viewport);
  if (volume && frames !== layer)
    drawThroughImages(
      volume,
      isDynamicLabelmapVolume(volume)
        ? getDynamicLabelmapGroups(volume)
        : [{ voxelManager: volume.voxelManager, imageIds: volume.imageIds }]
    );
  if (volume && !layer.volumeId)
    volumeOverImages(volume, frames.imageIds, {
      merged: frames === layer ? undefined : frames,
    });
  if (volume) madeVolume();
  return tagLabelmapVolume(volume);
}

let madeVolume = () => {};
/** A pane can start to draw a volume over images that have a proposal. */
export function onVolumeMade(callback: () => void) {
  madeVolume = callback;
}

function createLabelmapVolume(
  volumeId: string,
  layer: LabelmapLayer,
  viewport?: Types.IViewport
): Types.IImageVolume | undefined {
  const { imageIds } = layer;
  const dynamic = createDynamicLabelmapVolume(volumeId, layer);
  if (dynamic) return dynamic;
  if (imageIds.length > 1 && !utilities.isRegularVolumeGrid(imageIds)) {
    return layer.volumeId
      ? undefined
      : reconstructionForViewport(layer, viewport);
  }
  return volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, imageIds);
}

/**
 * Gets the dynamic labelmap volume of the primary labelmap of a segmentation,
 * and creates it when the labelmap references a 4D series.
 *
 * Unlike `getOrCreateLabelmapVolume`, a 3D labelmap gets no volume and no
 * merged images.
 *
 * @returns undefined when the primary labelmap is not a 4D labelmap, or when
 * the headers that tell so have not arrived. A later call asks them again.
 */
function getOrCreateDynamicLabelmapVolume(
  segmentation: Segmentation,
  layer = getLabelmap(
    segmentation,
    ensureLabelmapState(segmentation)?.primaryLabelmapId
  )
): Types.IImageVolume | undefined {
  if (!layer) {
    return;
  }

  const cachedVolume = cachedLabelmapVolume(layer);
  let volume: Types.IImageVolume | undefined;

  if (cachedVolume) {
    // shortcut: a merged voxel shows one label. The callers read or edit each
    // of several images, so only a viewport gets the merged volume.
    if (
      isDynamicLabelmapVolume(cachedVolume) &&
      !madeOf.get(cachedVolume)?.merged
    ) {
      volume = cachedVolume;
      renumberDynamicLabelmapVolume(volume, layer);
    }
  } else if (
    !layer.volumeId &&
    layer.imageIds?.length &&
    !hasSeveralImagesPerSource(layer)
  ) {
    const volumeId = layer.geometryVolumeId ?? newGeometryId();
    volume = createDynamicLabelmapVolume(volumeId, layer);
    if (volume) {
      layer.geometryVolumeId = volumeId;
      volumeOverImages(volume, layer.imageIds);
      madeVolume();
    }
  }

  if (!volume) {
    return;
  }

  // The phase of a mask made from contours says nothing about their edits.
  if (
    segmentation.sourceRepresentation !== 'Contour' &&
    layer.labelmapId === ensureLabelmapState(segmentation)?.primaryLabelmapId
  ) {
    setDynamicLabelmapVolumeId(segmentation.segmentationId, volume.volumeId);
  }

  return tagLabelmapVolume(volume);
}

function getLabelmapIds(segmentation: Segmentation): string[] {
  return getLabelmaps(segmentation).map((layer) => layer.labelmapId);
}

function getLabelmapDataById(
  segmentation: Segmentation,
  labelmapId: string
): LabelmapSegmentationData | undefined {
  const labelmapState = ensureLabelmapState(segmentation);
  const layer = labelmapState?.labelmaps?.[labelmapId];
  if (!labelmapState || !layer) {
    return;
  }

  return {
    volumeId: layer.volumeId,
    referencedVolumeId: layer.referencedVolumeId,
    imageIds: layer.imageIds,
    referencedImageIds: layer.referencedImageIds,
    sourceRepresentationName: labelmapState.sourceRepresentationName,
    primaryLabelmapId: labelmapId,
    labelmaps: {
      [labelmapId]: layer,
    },
    segmentBindings: Object.fromEntries(
      Object.entries(labelmapState.segmentBindings).filter(
        ([, binding]) => binding.labelmapId === labelmapId
      )
    ),
  };
}

function getScalarArrayLengthFromLabelmap(layer: LabelmapLayer): number {
  if (layer.volumeId) {
    return cache.getVolume(layer.volumeId)?.voxelManager?.getScalarDataLength();
  }

  const firstImageId = layer.imageIds?.[0];
  const firstImage = firstImageId ? cache.getImage(firstImageId) : null;
  if (!firstImage || !layer.imageIds?.length) {
    return 0;
  }

  return firstImage.voxelManager.getScalarDataLength() * layer.imageIds.length;
}

function getLabelmapForImageId(
  segmentation: Segmentation,
  imageId: string
): LabelmapLayer | undefined {
  return getLabelmaps(segmentation).find((layer) =>
    (layer.imageIds ?? getIrregularLabelmapFrames(layer)?.imageIds)?.includes(
      imageId
    )
  );
}

function getLabelmapForVolumeId(
  segmentation: Segmentation,
  volumeId: string
): LabelmapLayer | undefined {
  return getLabelmaps(segmentation).find(
    (layer) =>
      layer.volumeId === volumeId || layer.geometryVolumeId === volumeId
  );
}

export {
  getLabelmap,
  getLabelmapDataById,
  getLabelmapForImageId,
  getLabelmapForVolumeId,
  getLabelmapIds,
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
  getScalarArrayLengthFromLabelmap,
  registerLabelmap,
  removeLabelmap,
  tagLabelmapVolume,
};
