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
import { isSuvScaledImage, isSuvScaledVolume } from '../suvFactor';
import { getPixelValueUnits } from '../getPixelValueUnits';
import { getLabelmapReferenceVolume } from './getReferenceVolumeForSegmentation';
import {
  getOrCreateLabelmapVolume,
  getOrCreateDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel';
import { getDynamicLabelmapDimensionGroup } from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { getActiveSegmentIndex } from '../../stateManagement/segmentation/getActiveSegmentIndex';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { getViewportsWithSegmentation } from '../../stateManagement/segmentation/getViewportIdsWithSegmentation';
import { getCurrentLabelmapImageIdsForViewport } from '../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import { getStrategyData } from '../../tools/segmentation/strategies/utils/getStrategyData';
import type { StrategyData } from '../../tools/segmentation/strategies/utils/getStrategyData';
import { getIrregularLabelmapFrames } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import {
  labelmapFrameGroup,
  labelmapReferenceGroups,
} from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import { workerLabelmaps, isSameImagePlane } from './workerLabelmaps';
import { measureInSeries, type MeasuredSlices } from './sourceSlices';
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
  return workerLabelmaps(segmentation, requested, mode, viewport).flatMap(
    (selection) => {
      const { source, indices } = selection;
      const segVolumeId =
        source.volumeId ??
        getOrCreateDynamicLabelmapVolume(segmentation, source)?.volumeId;
      const reference = getLabelmapReferenceVolume(
        viewport,
        segmentation,
        source
      );
      const stack = segVolumeId
        ? undefined
        : selection.stack(
            referencesOnDisplay(
              source,
              viewport,
              reference as Types.IDynamicImageVolume
            )
          );
      if (stack && !stack.imageIds.length) return [];
      let segImageIds = stack?.imageIds ?? source.imageIds;
      let referencedImageIds =
        stack?.references.length && stack.references.every(Boolean)
          ? stack.references
          : undefined;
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
        ({ segImageIds, imageIds: referencedImageIds } = pairOnDisplay(
          viewport,
          reference as Types.IDynamicImageVolume,
          segImageIds,
          referencedImageIds
        ));
        if (!segImageIds.length) return [];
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
        reference,
      };
    }
  );
};

/**
 * What the statistics of a labelmap measure image by image, or undefined when
 * they can measure the labelmap as one volume.
 *
 * A mask has one image for each source image, and a volume is only a view over
 * them. The volume is right when its slices are the slices of the series at
 * even steps. With a missing slice, uneven spacing, or masks for only some
 * slices, each image is measured where it really lies.
 *
 * @param imageIds - the source image of each labelmap image, for a labelmap
 * without a volume
 * @param asImages - gives the images also when one volume would do
 * @returns the images, and whether a volume could hold them (`fitsVolume`): a
 * pane shows a regular 4D series as images, and its volume is not in the cache.
 * What is loaded must not change a result.
 */
export function getStatisticsImages(
  { operationData, segVolumeId, segImageIds, reconstructableVolume, reference },
  imageIds: string[] | undefined,
  viewport?: Types.IViewport,
  asImages = false
):
  | {
      segImageIds: string[];
      imageIds: string[];
      slices: MeasuredSlices;
      fitsVolume: boolean;
    }
  | undefined {
  const { selection, segmentationId } = operationData;
  let fitsVolume = false;
  if (segVolumeId) {
    const phase = getDynamicLabelmapDimensionGroup(
      cache.getVolume(segVolumeId),
      viewport
    );
    // A pane can show a 4D series as images, without a volume to read.
    const isImagesOnly =
      phase &&
      !reference &&
      !cache.getVolumeContainingImageId(phase.referencedImageIds.find(Boolean));
    fitsVolume = !getIrregularLabelmapFrames(selection.source);
    if (!asImages && !isImagesOnly && fitsVolume) return;
    const stack = selection.stack(
      phase ? new Set(phase.referencedImageIds.filter(Boolean)) : undefined
    );
    ({ segImageIds, imageIds } = reference?.isDynamicVolume?.()
      ? pairOnDisplay(viewport, reference, stack.imageIds, stack.references)
      : { segImageIds: stack.imageIds, imageIds: stack.references });
  }
  const slices = getSourceSlices(
    [segmentationId],
    imageIds,
    viewport,
    reference
  );
  // A mask that fills its source volume can use it. Without one, a volume of
  // the masked slices alone would miss the slices next to them.
  const isWhole = reference || !slices.hasOtherSlices();
  if (!asImages && !segVolumeId && reconstructableVolume && isWhole) return;
  return { segImageIds, imageIds, slices, fitsVolume };
}

/**
 * The spacing of a labelmap volume. A volume of a single image takes the pixel
 * spacing as its depth when the file states none, so its depth is read from
 * the source image. `hasSize` is false when no depth or no pixel size is
 * known. `voxelVolume` is given when a calibration of the image makes it differ
 * from the spacing, which stays the one that places the voxels.
 */
export function getMeasuredSpacing(
  { operationData, reference },
  {
    segmentationImageData: imageData,
    imageVolume,
  }: Pick<StrategyData, 'segmentationImageData' | 'imageVolume'>,
  viewport?: Types.IViewport
): {
  spacing: Types.Point3;
  /** Whether `spacing` holds the real size of a pixel. */
  hasPixelSize: boolean;
  hasSize: boolean;
  voxelVolume?: number;
} {
  const spacing = [...imageData.getSpacing()] as Types.Point3;
  const volume =
    operationData.volumeId && cache.getVolume(operationData.volumeId);
  const hasPixelSize = ![volume, reference, imageVolume].some(
    (source) => source?.hasPixelSpacing === false
  );
  if (imageData.getDimensions()[2] !== 1) {
    return { spacing, hasPixelSize, hasSize: hasPixelSize };
  }
  const imageId: string =
    operationData.referencedImageIds?.[0] ??
    volume?.referencedImageIds?.[0] ??
    cache.getImage(volume?.imageIds?.[0])?.referencedImageId ??
    volume?.imageIds?.[0];
  const plane = imageId && metaData.get('imagePlaneModule', imageId);
  if (!plane) return { spacing, hasPixelSize, hasSize: true };
  const { segmentationId } = operationData;
  const slices = getSourceSlices(
    [segmentationId],
    [imageId],
    viewport,
    reference
  );
  const depth = slices.depthOf(imageId);
  if (depth) {
    const measured = slices.voxelVolumeOf(imageId);
    const stated = plane.columnPixelSpacing * plane.rowPixelSpacing * depth;
    const isCalibrated = measured && !utilities.isEqual(measured, stated);
    spacing[2] = depth;
    return {
      spacing,
      hasPixelSize,
      hasSize: measured !== undefined,
      ...(isCalibrated && {
        voxelVolume: spacing[0] * spacing[1] * depth * (measured / stated),
      }),
    };
  }
  // An application can give a volume of one slice its own depth.
  const standIn = utilities.calculateSpacingBetweenImageIds([imageId]);
  return {
    spacing,
    hasPixelSize,
    hasSize: !utilities.isEqual(spacing[2], standIn),
  };
}

/** Measures source images among the slices of the series that the panes show. */
export function getSourceSlices(
  segmentationIds: string[],
  imageIds: string[],
  viewport?: Types.IViewport,
  reference?: Types.IImageVolume
) {
  const viewports = viewport
    ? [viewport]
    : segmentationIds.flatMap(getViewportsWithSegmentation);
  return measureInSeries(imageIds, reference, viewports);
}

/**
 * The source images of the phase on display that have a mask, or undefined for
 * a mask that is not 4D. A 4D mask over images that are no regular grid has no
 * volume that selects the phase, and masks of the other phases never belong to
 * the images on display. Empty when the phase has no masks.
 */
function referencesOnDisplay(
  layer: LabelmapLayer,
  viewport?: Types.IViewport,
  reference?: Types.IDynamicImageVolume
): Set<string> | undefined {
  const groups = labelmapReferenceGroups(layer);
  if (!groups) return;
  const groupOf = (imageId: string) => labelmapFrameGroup(layer, imageId);
  const current = (
    viewport as Types.IViewport & { getCurrentImageId?(): string }
  )?.getCurrentImageId?.();
  const group =
    groupOf(current) ??
    (reference?.isDynamicVolume?.()
      ? reference
          .getDimensionGroupImageIds(
            utilities.getViewportDimensionGroup(viewport, reference)
          )
          .map(groupOf)
          .find(Boolean)
      : (utilities.getViewportDimensionGroup(viewport) ??
        groups.findIndex(Boolean) + 1));
  return new Set(groups[group - 1]);
}

/** The image of each slice in a phase of a 4D volume, and the place of each
 * image. A phase that misses a slice has a hole for it. */
function placesOf(source: Types.IDynamicImageVolume) {
  const slicesOf = (group: number) =>
    source.getDimensionGroupSliceImageIds?.(group) ??
    source.getDimensionGroupImageIds(group);
  const places = new Map<string, { group: number; z: number }>();
  for (let group = 1; group <= source.numDimensionGroups; group++) {
    slicesOf(group).forEach((id, z) => id && places.set(id, { group, z }));
  }
  return { slicesOf, places };
}

/** When only some planes have masks, keep the slice index of each
 * reference within its group. A partial stack does not start at z=0. */
export function displayedFrames(
  viewport: Types.IViewport | undefined,
  source: Types.IDynamicImageVolume,
  refs: string[]
) {
  const { slicesOf, places } = placesOf(source);
  const shown = slicesOf(utilities.getViewportDimensionGroup(viewport, source));
  return refs.map((id) => {
    const imageId = shown[places.get(id)?.z];
    if (!imageId)
      throw new Error('Labelmap references do not match the source volume');
    return imageId;
  });
}

/**
 * The labelmap images with the source image that the pane shows for each. All
 * phases share a mask of a single phase. The slices that the phase on display
 * does not have are left out, and so are the masks of the other phases.
 */
function pairOnDisplay(
  viewport: Types.IViewport | undefined,
  source: Types.IDynamicImageVolume,
  segImageIds: string[],
  refs: string[]
) {
  const { slicesOf, places } = placesOf(source);
  const group = utilities.getViewportDimensionGroup(viewport, source);
  const shown = slicesOf(group);
  const own = refs.map((id) => places.get(id));
  if (!own.every(Boolean))
    throw new Error('Labelmap references do not match the source volume');
  const isShared = own.every((place) => place.group === own[0].group);
  const imageIds = own.map((place) =>
    isShared || place.group === group ? shown[place.z] : undefined
  );
  return {
    segImageIds: segImageIds.filter((_, i) => imageIds[i]),
    imageIds: imageIds.filter(Boolean),
  };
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
 * @param slices - The measured source images. They give each labelmap image
 * the volume of its voxels in mm³, undefined when the size is not known: the
 * spacing of a single image has no real depth.
 * @returns The segmentation and image info arrays
 */
export const prepareStackDataForWorker = (
  segImageIds: string[],
  referencedImageIds?: string[],
  slices?: MeasuredSlices
) => {
  const segmentationInfo = [];
  const imageInfo = [];

  for (const [index, segImageId] of segImageIds.entries()) {
    const segImage = cache.getImage(segImageId);
    const segPixelData = segImage.getPixelData();

    const { origin, direction, spacing, dimensions } =
      utilities.getImageDataMetadata(segImage);
    const refImageId =
      referencedImageIds?.[index] ?? segImage.referencedImageId;

    segmentationInfo.push({
      scalarData: segPixelData,
      dimensions,
      spacing,
      origin,
      direction,
      voxelVolume: slices?.voxelVolumeOf(refImageId),
    });

    // Add image info if referenced image exists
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

/**
 * What the values of an image are. An image of a series states its modality,
 * and its loader what it did to the pixels. The slices of a volume that an
 * application made state neither. Then the volume says it, with the
 * `metadata.Modality` and the `scaling` that the ROI tools read too.
 */
function describeValues(imageId: string | undefined) {
  if (!imageId) return { isPreScaled: false, isSuvScaled: false };
  const modality: string | undefined = metaData.get(
    'generalSeriesModule',
    imageId
  )?.modality;
  const volume = modality
    ? undefined
    : cache.getVolumeContainingImageId(imageId)?.volume;
  if (volume) {
    return {
      modality: volume.metadata?.Modality,
      isPreScaled: Object.keys(volume.scaling ?? {}).length > 0,
      isSuvScaled: isSuvScaledVolume(volume),
    };
  }
  return {
    modality,
    isPreScaled: !!cache.getImage(imageId)?.preScale?.scaled,
    isSuvScaled: isSuvScaledImage(imageId),
  };
}

/** Whether an image belongs to a PET. */
export const isPetImage = (imageId: string) =>
  describeValues(imageId).modality === 'PT';

/** Whether the values of an image are in SUV. */
export function isSuvImage(imageId: string): boolean {
  const { isPreScaled, isSuvScaled } = describeValues(imageId);
  return isPreScaled && isSuvScaled;
}

/** The unit of the values of an image, empty when nothing says what they are. */
export function getUnitOfImage(imageId: string | undefined): string {
  const { modality, ...options } = describeValues(imageId);
  return getPixelValueUnits(modality, imageId, options);
}

/**
 * The unit of the values that a segment has on some images, when `unit` is the
 * one of its series. It is `unknown` when they have none in common: a PET whose
 * files give a factor to SUV for some of its slices only.
 */
export function getUnitOfImages(imageIds: string[], unit: string): string {
  const cached = imageIds.filter((imageId) => cache.getImage(imageId));
  const isSuv = new Set(cached.map(isSuvImage));
  if (isSuv.size > 1) return 'unknown';
  if (!cached.length || isSuv.has(unit === 'SUV')) return unit;
  return getUnitOfImage(cached[0]);
}

/** The image id and the options of the unit of the values of an image. */
function getModalityUnitInfo(refImageId: string) {
  const { isPreScaled, isSuvScaled } = describeValues(refImageId);

  return { refImageId, modalityUnitOptions: { isPreScaled, isSuvScaled } };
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
