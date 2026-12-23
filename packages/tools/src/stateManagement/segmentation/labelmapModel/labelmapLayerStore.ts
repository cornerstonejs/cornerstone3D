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
import { getIrregularLabelmapFrames } from './labelmapImageIdMapping';
import {
  createDynamicLabelmapVolume,
  isDynamicLabelmapVolume,
  renumberDynamicLabelmapVolume,
  setDynamicLabelmapVolumeId,
} from './dynamicLabelmapVolume';
import { retireMaskVolumes } from './maskImageLifetime';
import {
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
  // The layer is no part of the mask any more. A redo registers it again, and
  // is refused when the cache needed the space of its images meanwhile.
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

/** The layer with one image for each slice, that a volume of the library shows. */
const framesOf = new WeakMap<Types.IImageVolume, LabelmapLayer>();

/**
 * The cached volume of a layer. A layer with several mask images for a source
 * image can get, lose or replace one of them. The volume of its former images
 * then goes as soon as no viewport draws it, and the layer gets a new one.
 */
function cachedLabelmapVolume(
  layer: LabelmapLayer
): Types.IImageVolume | undefined {
  const { volumeId, geometryVolumeId } = layer;
  const id = volumeId ?? geometryVolumeId;
  const volume = id && cache.getVolume(id);
  if (!volume || volumeId) return volume;
  const frames = oneImagePerSource(layer);
  const shown = framesOf.get(volume) ?? layer;
  if (!frames || shown === frames) return volume;
  delete layer.geometryVolumeId;
  // The mask images belong to the application, also those that left the layer.
  retireMaskVolumes([id], shown.imageIds.filter(mergedSources));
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
            framesOf.get(cachedVolume) ?? layer,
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
  if (volume && frames !== layer) framesOf.set(volume, frames);
  return tagLabelmapVolume(volume);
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
    if (isDynamicLabelmapVolume(cachedVolume) && !framesOf.has(cachedVolume)) {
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
    if (volume) layer.geometryVolumeId = volumeId;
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
