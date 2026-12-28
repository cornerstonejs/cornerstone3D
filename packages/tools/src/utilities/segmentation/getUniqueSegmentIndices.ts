import type { Types } from '@cornerstonejs/core';
import { cache, utilities } from '@cornerstonejs/core';
import { SegmentationRepresentations } from '../../enums';
import { getCachedSegmentIndices, setCachedSegmentIndices } from './utilities';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/labelmapLayerStore';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { labelmapReferenceGroups } from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import { forEachLabelmapImageReference } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { getShownGroup } from '../../stateManagement/segmentation/labelmapModel/shownTimePoint';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../types/LabelmapTypes';

/**
 * Retrieves the unique segment indices from a given segmentation. They come
 * from its source representation. A labelmap or surface that was converted from
 * contours can be older than the contours, so it is not asked.
 *
 * For a labelmap these are the segments that have at least one voxel: the
 * label values of the voxels of every labelmap layer, each mapped to its
 * segment. A 4D labelmap gives the segments of the dimension group on display.
 * Each call reads the voxels, so an edit costs nothing more and the answer
 * holds also after a write that fired no SEGMENTATION_DATA_MODIFIED. The
 * answer for surfaces is kept until the next
 * SEGMENTATION_DATA_MODIFIED of the segmentation.
 *
 * @param segmentationId - The ID of the segmentation.
 * @param viewport - Use this pane's dimension group instead of shared playback.
 * @returns An array of unique segment indices.
 * @throws If no geometryIds are found for the segmentationId.
 */
function getUniqueSegmentIndices(
  segmentationId: string,
  viewport?: Types.IViewport
) {
  const segmentation = getSegmentation(segmentationId);
  const { Labelmap, Contour, Surface } = segmentation?.representationData ?? {};
  const source = segmentation?.sourceRepresentation;
  const fromSurface =
    !!Surface && source === SegmentationRepresentations.Surface;

  if (Contour && source === SegmentationRepresentations.Contour) {
    return handleContourSegmentation(segmentation);
  }

  if (Labelmap && !fromSurface) {
    return handleLabelmapSegmentation(segmentation, viewport);
  }

  if (Contour && !fromSurface) {
    return handleContourSegmentation(segmentation);
  }

  // Attempt to fetch from cache first
  const cachedResult = getCachedSegmentIndices(segmentationId);
  if (cachedResult) {
    return cachedResult;
  }

  if (!segmentation) {
    throw new Error(
      `No segmentation found for segmentationId ${segmentationId}`
    );
  }

  let indices;
  if (segmentation.representationData.Surface) {
    indices = handleSurfaceSegmentation(segmentation);
  } else {
    throw new Error(
      `Unsupported segmentation type: ${segmentation.representationData}`
    );
  }

  // Update cache
  setCachedSegmentIndices(segmentationId, indices);

  return indices;
}

/**
 * The segments of a labelmap segmentation that have at least one voxel.
 */
function handleLabelmapSegmentation(
  segmentation: Segmentation,
  viewport?: Types.IViewport
): number[] {
  const segmentIndices = new Set<number>();

  getLabelmaps(segmentation).forEach((layer) => {
    const labelValues = new Set<number>();
    const dynamic = getOrCreateDynamicLabelmapVolume(segmentation, layer);
    const group =
      dynamic && getDynamicLabelmapDimensionGroup(dynamic, viewport);
    if (dynamic && !group) return;
    const readers = group
      ? getImageVoxelManagers(group.imageIds)
      : (getShownVoxelManagers(layer, viewport) ??
        getLayerVoxelManagers(layer));
    readers.forEach((voxelManager) =>
      addLabelValues(voxelManager, labelValues)
    );
    labelValues.forEach((labelValue) =>
      segmentIndices.add(layer.labelToSegmentIndex?.[labelValue] ?? labelValue)
    );
  });

  return Array.from(segmentIndices).sort((a, b) => a - b);
}

/**
 * The voxel managers of the time point on display, for a 4D labelmap of a series
 * with missing or uneven slices. It has no volume that could tell the time point.
 */
function getShownVoxelManagers(
  layer: LabelmapLayer,
  viewport?: Types.IViewport
): Types.IVoxelManager<number>[] | undefined {
  const groups = viewport && labelmapReferenceGroups(layer);
  if (!groups) return;
  const shown = new Set(groups[getShownGroup(layer, viewport) - 1]);
  const imageIds: string[] = [];
  forEachLabelmapImageReference(layer, (reference, imageId) => {
    if (shown.has(reference)) imageIds.push(imageId);
  });
  return getImageVoxelManagers(imageIds);
}

/**
 * The voxel managers that hold the voxels of one labelmap layer: those of its
 * volume, or of the dimension group on display of a 4D labelmap, or else those of
 * its images.
 */
function getLayerVoxelManagers(
  layer: LabelmapLayer
): Types.IVoxelManager<number>[] {
  const volumeId = layer.volumeId ?? layer.geometryVolumeId;
  const volume = volumeId
    ? (cache.getVolume(volumeId) as Types.IImageVolume)
    : undefined;

  if (volume && (layer.volumeId || isDynamicLabelmapVolume(volume))) {
    return getVolumeVoxelManagers(volume);
  }

  return getImageVoxelManagers(layer.imageIds);
}

/**
 * The voxel managers of a volume: its own when it holds an array, else those
 * of its images when every slice has one in the cache, else its own.
 */
function getVolumeVoxelManagers(
  volume: Types.IImageVolume
): Types.IVoxelManager<number>[] {
  const voxelManager = volume.voxelManager as Types.IVoxelManager<number>;

  if (voxelManager.getWritableScalarData?.()) {
    return [voxelManager];
  }

  const { imageIds, dimensions } = volume;
  if (imageIds?.length === dimensions[2]) {
    const imageVoxelManagers = getImageVoxelManagers(imageIds);
    if (imageVoxelManagers.length === imageIds.length) {
      return imageVoxelManagers;
    }
  }

  return [voxelManager];
}

function getImageVoxelManagers(
  imageIds: string[] = []
): Types.IVoxelManager<number>[] {
  return imageIds
    .map(
      (imageId) =>
        cache.getImage(imageId)?.voxelManager as Types.IVoxelManager<number>
    )
    .filter(Boolean);
}

/**
 * Adds the non-zero values of a voxel manager: from the runs of an RLE map
 * whose voxels outside the runs are 0, from the array that it holds, or one
 * voxel at a time.
 */
function addLabelValues(
  voxelManager: Types.IVoxelManager<number>,
  labelValues: Set<number>
): void {
  const { map } = voxelManager;

  if (map instanceof utilities.RLEVoxelMap && !map.defaultValue) {
    map.forEach((_baseIndex, { value }) => {
      if (value) {
        labelValues.add(value);
      }
    });
    return;
  }

  const scalarData = voxelManager.getWritableScalarData?.();
  if (scalarData) {
    addArrayLabelValues(scalarData, labelValues);
    return;
  }

  voxelManager.forEach(({ value }) => {
    if (value) {
      labelValues.add(Number(value));
    }
  });
}

/**
 * Adds the non-zero values of an array. For values of one or two bytes it
 * reads four bytes at a time and skips the zero words, since most voxels of a
 * labelmap are zero.
 */
function addArrayLabelValues(
  scalarData: Types.PixelDataTypedArray,
  labelValues: Set<number>
): void {
  const { BYTES_PER_ELEMENT, byteOffset, length } = scalarData;
  const valuesPerWord = 4 / BYTES_PER_ELEMENT;
  const wordCount =
    BYTES_PER_ELEMENT <= 2 && byteOffset % 4 === 0
      ? Math.floor(length / valuesPerWord)
      : 0;
  const words = wordCount
    ? new Uint32Array(scalarData.buffer, byteOffset, wordCount)
    : undefined;
  let lastValue = 0;

  for (let word = 0; word < wordCount; word++) {
    if (words[word] === 0) {
      continue;
    }
    const end = (word + 1) * valuesPerWord;
    for (let index = word * valuesPerWord; index < end; index++) {
      const value = scalarData[index];
      if (value && value !== lastValue) {
        labelValues.add(value);
        lastValue = value;
      }
    }
  }

  for (let index = wordCount * valuesPerWord; index < length; index++) {
    const value = scalarData[index];
    if (value && value !== lastValue) {
      labelValues.add(value);
      lastValue = value;
    }
  }
}

function handleContourSegmentation(segmentation: Segmentation): number[] {
  const map = segmentation.representationData.Contour.annotationUIDsMap;
  return [...(map?.entries() ?? [])]
    .filter(([, ids]) => ids.size)
    .map(([index]) => index)
    .sort((a, b) => a - b);
}

function handleSurfaceSegmentation(segmentation) {
  const geometryIds =
    segmentation.representationData.Surface?.geometryIds ?? [];
  return Array.from(geometryIds.keys())
    .map(Number)
    .sort((a, b) => a - b);
}

export { getUniqueSegmentIndices };
