import {
  cache,
  utilities,
  eventTarget,
  Enums,
  triggerEvent,
  metaData,
  type Types,
  type VideoViewport,
} from '@cornerstonejs/core';
import getOrCreateImageVolume from './getOrCreateImageVolume';
import { getLabelmapReferenceVolume } from './getReferenceVolumeForSegmentation';
import {
  getOrCreateLabelmapVolume,
  getOrCreateDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel';
import { getActiveSegmentIndex } from '../../stateManagement/segmentation/getActiveSegmentIndex';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { getViewportsWithSegmentation } from '../../stateManagement/segmentation/getViewportIdsWithSegmentation';
import { getCurrentLabelmapImageIdsForViewport } from '../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import { getStrategyData } from '../../tools/segmentation/strategies/utils/getStrategyData';
import type { StrategyData } from '../../tools/segmentation/strategies/utils/getStrategyData';
import { workerLabelmaps, isSameImagePlane } from './workerLabelmaps';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'utilities.segmentation.utilsForWorker'
);

/**
 * Trigger worker progress event
 * @param workerType - The worker type
 * @param progress - The progress value (0-100)
 */
export const triggerWorkerProgress = (workerType, progress) => {
  triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
    progress,
    type: workerType,
  });
};

/**
 * Get segmentation data for processing
 * @param segmentationId - The segmentation ID
 * @param segmentIndices - The segment indices to process
 * @returns Object containing segmentation data and operation data
 */
export const getSegmentationDataForWorker = (
  segmentationId: string,
  segmentIndices: number | number[],
  viewport: Types.IViewport | undefined,
  mode: 'individual' | 'collective'
) => {
  const segmentation = getSegmentation(segmentationId);
  if (!segmentation?.representationData) {
    cs3dLogger.debug(
      'getSegmentationDataForWorker: segmentation missing or not ready',
      segmentationId
    );
    return null;
  }

  const { representationData } = segmentation;

  const { Labelmap } = representationData;

  if (!Labelmap) {
    cs3dLogger.debug('No labelmap found for segmentation', segmentationId);
    return null;
  }

  const requested = Array.isArray(segmentIndices)
    ? segmentIndices
    : [segmentIndices ?? getActiveSegmentIndex(segmentationId)];
  return workerLabelmaps(segmentation, requested, mode, viewport).map(
    (selection) => {
      const { source, indices } = selection;
      const segVolumeId =
        source.volumeId ??
        getOrCreateDynamicLabelmapVolume(segmentation, source)?.volumeId;
      const stack = segVolumeId ? undefined : selection.stack();
      const segImageIds = stack?.imageIds ?? source.imageIds;
      let referencedImageIds =
        stack?.references.length && stack.references.every(Boolean)
          ? stack.references
          : undefined;
      const reference = getLabelmapReferenceVolume(
        viewport,
        segmentation,
        source
      );
      const complete =
        !stack?.sparse &&
        (!reference || referencedImageIds?.length === reference.dimensions[2]);
      // Match the grid checks in the mask and reference loaders. Statistics
      // can still count a shifted acquisition by pairing the original frames.
      const reconstructableVolume =
        !!segVolumeId ||
        (!!referencedImageIds &&
          complete &&
          utilities.isRegularVolumeGrid(referencedImageIds) &&
          utilities.isRegularVolumeGrid(segImageIds));
      if (
        !reconstructableVolume &&
        referencedImageIds &&
        reference?.isDynamicVolume?.()
      ) {
        referencedImageIds = displayedFrames(
          viewport,
          reference as Types.IDynamicImageVolume,
          referencedImageIds
        );
      }
      const operationData = {
        viewport,
        segmentationId,
        selection,
        volumeId: segVolumeId,
        referencedVolumeId: reconstructableVolume
          ? (reference?.volumeId ?? source.referencedVolumeId)
          : undefined,
        referencedImageIds,
        imageIds: segImageIds,
      };
      return {
        operationData,
        segVolumeId,
        segImageIds,
        reconstructableVolume,
        indices,
      };
    }
  );
};

/** When only some planes have masks, keep the slice index of each
 * reference within its group. A partial stack does not start at z=0. */
export function displayedFrames(
  viewport: Types.IViewport,
  source: Types.IDynamicImageVolume,
  refs: string[]
) {
  const shown = source.getDimensionGroupImageIds(
    utilities.getViewportDimensionGroup(viewport, source)
  );
  const indices = new Map<string, number>();
  for (let n = 1; n <= source.numDimensionGroups; n++) {
    source.getDimensionGroupImageIds(n).forEach((id, z) => indices.set(id, z));
  }
  return refs.map((id) => {
    const imageId = shown[indices.get(id)];
    if (!imageId)
      throw new Error('Labelmap references do not match the source volume');
    return imageId;
  });
}

/**
 * Prepare strategy data for volume operations
 * @param operationData - The operation data
 * @returns The strategy data
 */
export const prepareVolumeStrategyDataForWorker = (
  operationData
): StrategyData | null => {
  // Resolving by segmentation ID here would always read the primary layer.
  const volume = getOrCreateLabelmapVolume(operationData.selection.source);
  if (!volume) return null;
  const referencedVolumeId =
    operationData.referencedVolumeId ??
    getOrCreateImageVolume(operationData.referencedImageIds)?.volumeId;
  return getStrategyData({
    viewport: operationData.viewport,
    operationData: {
      ...operationData,
      volumeId: volume.volumeId,
      referencedVolumeId,
    },
    strategy: {},
  });
};

/**
 * Prepare image info for worker tasks
 * @param imageVoxelManager - The image voxel manager
 * @param imageData - The image data
 * @returns The image info
 */
export const prepareImageInfo = (imageVoxelManager, imageData) => {
  const imageScalarData = imageVoxelManager.getCompleteScalarDataArray();

  return {
    scalarData: imageScalarData,
    dimensions: imageData.getDimensions(),
    spacing: imageData.getSpacing(),
    origin: imageData.getOrigin(),
    direction: imageData.getDirection(),
  };
};

/**
 * Prepare stack data for worker tasks
 * @param segImageIds - The segmentation image IDs
 * @param referencedImageIds - The image of each labelmap image, as
 * `getReferencedImageIdsOfLabelmap` gives them; without it, the
 * `referencedImageId` of each labelmap image
 * @returns The segmentation and image info arrays
 */
export const prepareStackDataForWorker = (
  segImageIds: string[],
  referencedImageIds?: string[]
) => {
  const segmentationInfo = [];
  const imageInfo = [];

  for (const [index, segImageId] of segImageIds.entries()) {
    const segImage = cache.getImage(segImageId);
    const segPixelData = segImage.getPixelData();

    const { origin, direction, spacing, dimensions } =
      utilities.getImageDataMetadata(segImage);

    segmentationInfo.push({
      scalarData: segPixelData,
      dimensions,
      spacing,
      origin,
      direction,
    });

    // Add image info if referenced image exists
    const refImageId =
      referencedImageIds?.[index] ?? segImage.referencedImageId;
    if (refImageId) {
      const refImage = cache.getImage(refImageId);

      if (!refImage) {
        throw new Error(
          `getStatistics: the image ${refImageId} of the labelmap image ${segImageId} is not in the cache. The frames of a video never are: the statistics of a labelmap over a video need a video viewport that shows the segmentation.`
        );
      }

      const refPixelData = refImage.getPixelData();

      const refVoxelManager = refImage.voxelManager;
      const refSpacing = [
        refImage.rowPixelSpacing,
        refImage.columnPixelSpacing,
      ];

      imageInfo.push({
        scalarData: refPixelData,
        dimensions: refVoxelManager
          ? refVoxelManager.dimensions
          : [refImage.columns, refImage.rows, 1],
        spacing: refSpacing,
      });
    }
  }

  return { segmentationInfo, imageInfo };
};

/**
 * The video viewport that shows a segmentation, the first of them when more
 * do, or undefined. The statistics of a labelmap over a video read the frame
 * on display of this viewport.
 */
export const getVideoViewportOfSegmentation = (
  segmentationId: string
): VideoViewport | undefined => {
  for (const viewport of getViewportsWithSegmentation(segmentationId)) {
    if (viewport?.type === Enums.ViewportType.VIDEO) {
      return viewport as VideoViewport;
    }
  }
};

/**
 * The data of the worker of the stack statistics for the frame on display of
 * a video viewport: the labelmap image of that frame, of the labelmap images
 * of the segmentation (as a stack reads its labelmap images), each paired
 * with the RGBA pixels of the frame, which the worker reads as red, green and
 * blue.
 *
 * @throws When the frame has no labelmap image, or the frame and its labelmap
 * image differ in size.
 */
export const prepareVideoFrameDataForWorker = (
  segmentationId: string,
  viewport: VideoViewport,
  segImageIds: string[]
) => {
  const frameNumber = viewport.getFrameNumber();
  const segImageIdSet = new Set(segImageIds);
  const frameSegImageIds = (
    getCurrentLabelmapImageIdsForViewport(viewport, segmentationId) ?? []
  ).filter((imageId) => segImageIdSet.has(imageId));
  if (!frameSegImageIds.length) {
    throw new Error(
      `getStatistics: frame ${frameNumber} of the video viewport ${viewport.id} has no labelmap image of the segmentation ${segmentationId}.`
    );
  }

  const frame = viewport.getImageData();
  const segmentationInfo = [];
  const imageInfo = [];

  for (const segImageId of frameSegImageIds) {
    const segImage = cache.getImage(segImageId);
    const { origin, direction, spacing, dimensions } =
      utilities.getImageDataMetadata(segImage);
    const frameScalarData = frame?.scalarData;

    if (
      !frameScalarData?.length ||
      frameScalarData.length !== dimensions[0] * dimensions[1] * 4
    ) {
      throw new Error(
        `getStatistics: frame ${frameNumber} of the video viewport ${viewport.id} has ${
          frameScalarData?.length ?? 0
        } RGBA values, and its labelmap image ${segImageId} is ${dimensions[0]} by ${dimensions[1]} pixels.`
      );
    }

    segmentationInfo.push({
      scalarData: segImage.getPixelData(),
      dimensions,
      spacing,
      origin,
      direction,
    });
    imageInfo.push({
      scalarData: frameScalarData,
      dimensions,
      spacing: [spacing[0], spacing[1]],
    });
  }

  return { segmentationInfo, imageInfo, frameNumber, frameSegImageIds };
};

/**
 * Gets the reference image ID and modality unit options based on segmentation data
 * @param segVolumeId - The segmentation volume ID
 * @param segImageIds - The segmentation image IDs
 * @param referencedImageIds - The image of each labelmap image of a stack, as
 * `getReferencedImageIdsOfLabelmap` gives them
 * @returns Object containing reference image ID and modality unit options
 */
export const getImageReferenceInfo = (
  segVolumeId,
  segImageIds,
  referencedImageIds?: string[],
  referenceVolumeId?: string,
  viewport?: Types.IViewport
) => {
  const reference = referenceVolumeId && cache.getVolume(referenceVolumeId);
  const shown = reference && utilities.getViewportVolume(viewport, reference);
  let refImageId = shown?.imageIds?.[0] ?? referencedImageIds?.[0];

  if (refImageId) {
    return getModalityUnitInfo(refImageId);
  }

  if (segVolumeId) {
    const segmentationVolume = cache.getVolume(segVolumeId);
    const imageIds = segmentationVolume.imageIds;

    const cachedImage = cache.getImage(imageIds[0]);

    if (cachedImage) {
      refImageId = cachedImage.referencedImageId;
    }
  } else if (segImageIds?.length) {
    const segImage = cache.getImage(segImageIds[0]);
    refImageId = segImage.referencedImageId;
  }

  return getModalityUnitInfo(refImageId);
};

/** The image id and the options of the unit of the values of an image. */
function getModalityUnitInfo(refImageId: string) {
  const refImage = refImageId ? cache.getImage(refImageId) : undefined;
  const scalingModule = metaData.get('scalingModule', refImageId);

  const modalityUnitOptions = {
    isPreScaled: Boolean(refImage?.preScale?.scaled),
    isSuvScaled: typeof scalingModule?.suvbw === 'number',
  };

  return { refImageId, modalityUnitOptions };
}

/**
 * The image that each labelmap image of a stack segmentation is drawn on:
 * its `referencedImageId`, else the image of the cache that lies on its
 * plane with its pixel grid, of the images of the viewports that show the
 * segmentation. An application that makes the labelmap images with
 * `createAndCacheLocalImage` from the geometry alone gives no
 * `referencedImageId`.
 *
 * @throws When a labelmap image references no image and no such image lies
 * on its plane.
 */
export const getReferencedImageIdsOfLabelmap = (
  segmentationId: string,
  segImageIds: string[]
): string[] => {
  let candidates: string[] | undefined;
  const getCandidates = () => {
    candidates ??= getViewportsWithSegmentation(segmentationId).flatMap(
      (pane) => {
        const viewport = pane as { getImageIds?: () => string[] } | undefined;

        return viewport?.getImageIds?.() ?? [];
      }
    );

    return candidates;
  };

  return segImageIds.map((segImageId) => {
    const segImage = cache.getImage(segImageId);

    if (segImage?.referencedImageId) {
      return segImage.referencedImageId;
    }

    const imageId = getCandidates().find((candidate) =>
      isSameImagePlane(segImage, cache.getImage(candidate))
    );

    if (!imageId) {
      throw new Error(
        `getStatistics: the labelmap image ${segImageId} references no image, and no image of the viewports that show the segmentation ${segmentationId} is in the cache on its plane with its size. Give the labelmap images a referencedImageId, or show the segmentation over the images that it was drawn on.`
      );
    }

    return imageId;
  });
};
