import {
  cache,
  imageLoader,
  volumeLoader,
  Enums,
  utilities,
} from '@cornerstonejs/core';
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
import {
  forEachLabelmapImageReference,
  getIrregularLabelmapFrames,
  hasMultipleLabelmapImagesPerReferencedImageId,
} from './labelmapImageIdMapping';
import {
  createDynamicLabelmapVolume,
  isDynamicLabelmapVolume,
  renumberDynamicLabelmapVolume,
  setDynamicLabelmapVolumeId,
} from './dynamicLabelmapVolume';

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
  if (layer?.geometryVolumeId && cache.getVolume(layer.geometryVolumeId)) {
    cache.removeVolumeLoadObject(layer.geometryVolumeId);
  }
  // The layer is no part of the mask any more. A redo registers it again, and
  // is refused when the cache needed the space of its images meanwhile.
  cache.releaseImages(layer?.imageIds ?? []);

  delete labelmapState.labelmaps[labelmapId];
}

// Layer names are local to a segmentation, while the volume cache is global.
function newGeometryId() {
  return 'labelmap-geometry:' + utilities.uuidv4();
}

function getOrCreateLabelmapVolume(
  layer: LabelmapLayer,
  viewport?: Types.IViewport
): Types.IImageVolume | undefined {
  const mergedVolume = getOrCreateMergedStackLabelmapVolume(layer);

  if (mergedVolume) {
    return mergedVolume;
  }

  const existingVolumeId = layer.volumeId ?? layer.geometryVolumeId;

  if (existingVolumeId) {
    const cachedVolume = cache.getVolume(existingVolumeId);

    if (cachedVolume) {
      return tagLabelmapVolume(
        isReconstruction(cachedVolume)
          ? reconstructionForViewport(layer, viewport, cachedVolume)
          : cachedVolume
      );
    }
  }

  const imageIds = layer.imageIds ?? [];

  if (!imageIds.length) {
    return;
  }

  const volumeId = layer.volumeId ?? layer.geometryVolumeId ?? newGeometryId();

  if (!layer.volumeId) {
    layer.geometryVolumeId = volumeId;
  }

  const dynamic = createDynamicLabelmapVolume(volumeId, layer);
  if (dynamic) return tagLabelmapVolume(dynamic);
  if (imageIds.length > 1 && !utilities.isRegularVolumeGrid(imageIds)) {
    return layer.volumeId
      ? undefined
      : tagLabelmapVolume(reconstructionForViewport(layer, viewport));
  }
  return tagLabelmapVolume(
    volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, imageIds)
  );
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

  const volumeId = layer.volumeId ?? layer.geometryVolumeId ?? newGeometryId();
  const cachedVolume = cache.getVolume(volumeId) as Types.IImageVolume;
  const volume = cachedVolume
    ? isDynamicLabelmapVolume(cachedVolume)
      ? cachedVolume
      : undefined
    : layer.imageIds?.length &&
      !layer.volumeId &&
      // shortcut: overlapping labelmap images use the merged static volume, as before 4D support
      !hasDuplicateReferencedImageIds(layer) &&
      createDynamicLabelmapVolume(volumeId, layer);

  if (!volume) {
    return;
  }

  if (!layer.volumeId) {
    renumberDynamicLabelmapVolume(volume, layer);
  }

  layer.geometryVolumeId ??= layer.volumeId ? undefined : volumeId;
  // The phase of a mask made from contours says nothing about their edits.
  if (
    segmentation.sourceRepresentation !== 'Contour' &&
    layer.labelmapId === ensureLabelmapState(segmentation)?.primaryLabelmapId
  ) {
    setDynamicLabelmapVolumeId(segmentation.segmentationId, volumeId);
  }

  return tagLabelmapVolume(volume);
}

function getOrCreateMergedStackLabelmapVolume(
  layer: LabelmapLayer
): Types.IImageVolume | undefined {
  if (layer.volumeId || !hasDuplicateReferencedImageIds(layer)) {
    return;
  }

  const volumeId = layer.geometryVolumeId ?? newGeometryId();
  const cachedVolume = cache.getVolume(volumeId);

  if (cachedVolume) {
    return tagLabelmapVolume(cachedVolume as Types.IImageVolume);
  }

  const imageIdsByReferencedImageId = new Map<string, string[]>();

  forEachLabelmapImageReference(layer, (referencedImageId, imageId) => {
    const imageIdsForReference =
      imageIdsByReferencedImageId.get(referencedImageId) ?? [];

    imageIdsForReference.push(imageId);
    imageIdsByReferencedImageId.set(referencedImageId, imageIdsForReference);
  });

  const mergedReferencedImageIds = Array.from(
    imageIdsByReferencedImageId.keys()
  );

  if (!mergedReferencedImageIds.length) {
    return;
  }

  let mergedImageIndex = 0;
  const mergedImages = imageLoader.createAndCacheDerivedImages(
    mergedReferencedImageIds,
    {
      getDerivedImageId: () => `${volumeId}-image-${mergedImageIndex++}`,
      targetBuffer: { type: 'Uint8Array' },
    }
  );

  mergedImages.forEach((mergedImage) => {
    const sourceImageIds = imageIdsByReferencedImageId.get(
      mergedImage.referencedImageId
    );

    if (!sourceImageIds?.length) {
      return;
    }

    const targetVoxelManager = mergedImage.voxelManager;
    const scalarDataLength = targetVoxelManager.getScalarDataLength();

    sourceImageIds.forEach((sourceImageId) => {
      const sourceImage = cache.getImage(sourceImageId);
      const sourceVoxelManager = sourceImage?.voxelManager;

      if (!sourceVoxelManager) {
        return;
      }

      const sourceScalarDataLength = sourceVoxelManager.getScalarDataLength();
      const length = Math.min(scalarDataLength, sourceScalarDataLength);

      for (let index = 0; index < length; index++) {
        const value = Number(sourceVoxelManager.getAtIndex(index));

        if (value !== 0) {
          targetVoxelManager.setAtIndex(index, value);
        }
      }
    });
  });

  layer.geometryVolumeId = volumeId;

  const mergedImageIds = mergedImages.map((image) => image.imageId);
  const mergedVolume = volumeLoader.createAndCacheVolumeFromImagesSync(
    volumeId,
    mergedImageIds
  );

  // Copies of the mask images, which live as long as their volume.
  cache.releaseImages(mergedImageIds);

  return tagLabelmapVolume(mergedVolume);
}

function hasDuplicateReferencedImageIds(layer: LabelmapLayer): boolean {
  return hasMultipleLabelmapImagesPerReferencedImageId(layer);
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
