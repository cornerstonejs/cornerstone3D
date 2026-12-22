import { getLabelmapPixels } from './dynamicLabelmapVolume';
import { cache } from '@cornerstonejs/core';
import type { Types, PlanarViewport } from '@cornerstonejs/core';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { getLabelmap, getOrCreateLabelmapVolume } from './labelmapLayerStore';
import {
  getIrregularLabelmapFrames,
  getLabelmapImageIdsForReferencedImageId,
  getReferencedImageIdForImageIndex,
} from './labelmapImageIdMapping';
import {
  getSegmentBinding,
  getSegmentIndexForLabelValue,
  getSegmentsOnLabelmap,
} from './labelmapSegmentBindings';
import { moveSegmentToPrivateLabelmap as defaultMoveSegmentToPrivateLabelmap } from './privateLabelmap';
import type { LabelmapRestoreStep } from '../../../utilities/segmentation/createLabelmapMemo';

type MoveSegmentToPrivateLabelmap = (
  segmentation: Segmentation,
  segmentIndex: number,
  options?: { moveStepCallback?: (step: LabelmapRestoreStep) => void }
) => LabelmapLayer | undefined;

type BeginLabelmapEditTransactionOptions = {
  segmentIndex: number;
  overwriteSegmentIndices?: number[];
  /** Locked segments. The edit skips their voxels, so they never cause a
   *  move of the edited segment to a private layer. */
  segmentsLocked?: number[];
  segmentationVoxelManager?: Types.IVoxelManager<number>;
  segmentationImageData?: vtkImageData;
  isInObject?: (point: Types.Point3) => boolean;
  isInObjectBoundsIJK?: Types.BoundsIJK;
  moveSegmentToPrivateLabelmap?: MoveSegmentToPrivateLabelmap;
  beforeMove?: () => void;
};

type LabelmapEditTransaction = {
  segmentIndex: number;
  labelmapId?: string;
  labelValue: number;
  sourceLayer?: LabelmapLayer;
  activeLayer?: LabelmapLayer;
  overwriteSegmentIndices: number[];
  protectedSegmentIndices: number[];
  movedSegment: boolean;
  /** Undo/redo step for a segment move performed by this transaction
   *  (layer registration + bulk voxel move + binding change), for recording
   *  on the stroke's memo. */
  moveStep?: LabelmapRestoreStep;
  /** The locked segments on layers other than the edited layer. The edit
   *  skips a voxel that one of these layers holds. */
  lockedVoxelsOnOtherLayers?: LockedLabelmapVoxels[];
};

/** The voxels of the locked segments on one layer. */
type LockedLabelmapVoxels = {
  segmentByValue?: Record<number, number>;
  voxelManager: Types.IVoxelManager<number>;
  labelValues: Set<number>;
};

type ResolveLabelmapLayerEditTargetOptions = {
  dimensionGroupNumber?: number;
  viewport?: Types.IViewport;
  imageId?: string;
  sourceLayer?: LabelmapLayer;
  preferVolume?: boolean;
};

type LabelmapLayerEditTarget = {
  imageId?: string;
  imageData?: vtkImageData;
  voxelManager?: Types.IVoxelManager<number>;
  volume?: Types.IImageVolume;
  image?: Types.IImage;
};

function getProtectedSegmentIndicesForLayer(
  segmentation: Segmentation,
  labelmapId: string,
  segmentIndex: number,
  overwriteSegmentIndices: number[] = []
): number[] {
  return getSegmentsOnLabelmap(segmentation, labelmapId).filter(
    (candidateSegmentIndex) =>
      candidateSegmentIndex !== segmentIndex &&
      !overwriteSegmentIndices.includes(candidateSegmentIndex)
  );
}

function hasProtectedSegmentOverwrite(
  segmentation: Segmentation,
  labelmapId: string,
  protectedSegmentIndices: number[],
  voxelManager?: Types.IVoxelManager<number>,
  options: Pick<
    BeginLabelmapEditTransactionOptions,
    'segmentationImageData' | 'isInObject' | 'isInObjectBoundsIJK'
  > = {}
): boolean {
  if (!voxelManager || !protectedSegmentIndices.length) {
    return false;
  }

  const protectedSet = new Set(protectedSegmentIndices);
  let hasConflict = false;

  voxelManager.forEach(
    ({ value }) => {
      if (!value || hasConflict) {
        return;
      }

      const candidateSegmentIndex = getSegmentIndexForLabelValue(
        segmentation,
        labelmapId,
        Number(value)
      );

      if (candidateSegmentIndex && protectedSet.has(candidateSegmentIndex)) {
        hasConflict = true;
      }
    },
    {
      imageData: options.segmentationImageData,
      isInObject: options.isInObject,
      boundsIJK: options.isInObjectBoundsIJK,
    }
  );

  return hasConflict;
}

function beginLabelmapEditTransaction(
  segmentation: Segmentation,
  options: BeginLabelmapEditTransactionOptions
): LabelmapEditTransaction {
  const { segmentIndex } = options;
  const overwriteSegmentIndices = options.overwriteSegmentIndices ?? [];

  if (!segmentIndex) {
    return {
      segmentIndex,
      labelValue: 0,
      overwriteSegmentIndices,
      protectedSegmentIndices: [],
      movedSegment: false,
    };
  }

  const binding = getSegmentBinding(segmentation, segmentIndex);
  const sourceLayer = binding
    ? getLabelmap(segmentation, binding.labelmapId)
    : undefined;

  if (!binding || !sourceLayer) {
    return {
      segmentIndex,
      labelValue: segmentIndex,
      overwriteSegmentIndices,
      protectedSegmentIndices: [],
      movedSegment: false,
    };
  }

  let activeLayer = sourceLayer;
  let labelmapId = binding.labelmapId;
  let labelValue = binding.labelValue;
  let movedSegment = false;

  const protectedSegmentIndices = getProtectedSegmentIndicesForLayer(
    segmentation,
    labelmapId,
    segmentIndex,
    overwriteSegmentIndices
  );

  // A locked segment means "do not paint here": setValue skips its voxels,
  // so it is not an overlap and does not move the segment to a private layer.
  const segmentsLocked = options.segmentsLocked ?? [];
  const shouldMoveSegment = hasProtectedSegmentOverwrite(
    segmentation,
    labelmapId,
    protectedSegmentIndices.filter(
      (protectedSegmentIndex) => !segmentsLocked.includes(protectedSegmentIndex)
    ),
    options.segmentationVoxelManager,
    {
      segmentationImageData: options.segmentationImageData,
      isInObject: options.isInObject,
      isInObjectBoundsIJK: options.isInObjectBoundsIJK,
    }
  );

  let moveStep: LabelmapRestoreStep | undefined;

  if (shouldMoveSegment) {
    options.beforeMove?.();
    const moveSegmentToPrivateLabelmap =
      options.moveSegmentToPrivateLabelmap ??
      defaultMoveSegmentToPrivateLabelmap;
    const privateLayer = moveSegmentToPrivateLabelmap(
      segmentation,
      segmentIndex,
      { moveStepCallback: (step) => (moveStep = step) }
    );
    const privateBinding = getSegmentBinding(segmentation, segmentIndex);

    if (privateLayer && privateBinding) {
      activeLayer = privateLayer;
      labelmapId = privateBinding.labelmapId;
      labelValue = privateBinding.labelValue;
      movedSegment = privateLayer.labelmapId !== sourceLayer.labelmapId;
    } else if (privateLayer) {
      activeLayer = privateLayer;
      labelmapId = privateLayer.labelmapId;
      labelValue = 1;
      movedSegment = privateLayer.labelmapId !== sourceLayer.labelmapId;
    }
  }

  return {
    segmentIndex,
    labelmapId,
    labelValue,
    sourceLayer,
    activeLayer,
    overwriteSegmentIndices,
    protectedSegmentIndices,
    movedSegment,
    moveStep,
  };
}

/**
 * Finds the locked segments that are on a layer other than `labelmapId`. An
 * edit of `labelmapId` reads the voxels of these layers, so that it does not
 * paint over a locked segment after a move to a private layer.
 */
function getLockedVoxelsOnOtherLayers(
  segmentation: Segmentation,
  labelmapId: string | undefined,
  segmentsLocked: number[] = [],
  targetOptions: ResolveLabelmapLayerEditTargetOptions = {}
): LockedLabelmapVoxels[] {
  const labelValuesByLayer = new Map<string, Set<number>>();

  for (const lockedSegmentIndex of segmentsLocked) {
    const binding = getSegmentBinding(segmentation, lockedSegmentIndex);
    if (!binding || binding.labelmapId === labelmapId) {
      continue;
    }

    if (!labelValuesByLayer.has(binding.labelmapId)) {
      labelValuesByLayer.set(binding.labelmapId, new Set());
    }
    labelValuesByLayer.get(binding.labelmapId).add(binding.labelValue);
  }

  const lockedVoxels: LockedLabelmapVoxels[] = [];
  labelValuesByLayer.forEach((labelValues, lockedLabelmapId) => {
    const layer = getLabelmap(segmentation, lockedLabelmapId);
    if (!layer) {
      return;
    }

    // A sparse sibling can contain no image on this slice. If several
    // images share the reference, respect protection on every one.
    const images = editsVolume(layer, targetOptions)
      ? [undefined]
      : matchingFrames(layer, targetOptions);
    for (const imageId of images) {
      const { voxelManager } = resolveLabelmapLayerEditTarget(
        layer,
        imageId ? { ...targetOptions, imageId } : targetOptions
      );
      if (voxelManager) {
        lockedVoxels.push({
          voxelManager,
          labelValues,
          segmentByValue: layer.labelToSegmentIndex,
        });
      }
    }
  });

  return lockedVoxels;
}

function getViewportImageIds(viewport?: Types.IViewport): string[] {
  const stackViewport = viewport as PlanarViewport;

  return typeof stackViewport?.getImageIds === 'function'
    ? stackViewport.getImageIds()
    : [];
}

function getCurrentViewportImageId(viewport?: Types.IViewport): string {
  const stackViewport = viewport as PlanarViewport;

  return typeof stackViewport?.getCurrentImageId === 'function'
    ? stackViewport.getCurrentImageId()
    : undefined;
}

/** A volume over images that are not one regular grid is edited through its
 * frames, unless the stroke itself is on a volume grid. */
function editsVolume(
  layer: LabelmapLayer,
  options: Pick<ResolveLabelmapLayerEditTargetOptions, 'preferVolume'>
): boolean {
  return (
    !!options.preferVolume ||
    (!!layer.volumeId && !getIrregularLabelmapFrames(layer))
  );
}

function matchingFrames(
  maskLayer: LabelmapLayer,
  options: ResolveLabelmapLayerEditTargetOptions
): string[] {
  const layer = getIrregularLabelmapFrames(maskLayer) ?? maskLayer;
  const current =
    options.imageId ?? getCurrentViewportImageId(options.viewport);
  const images = layer.imageIds;
  if (!current || !images?.length) return [];
  if (images.includes(current)) return [current];

  const source =
    options.sourceLayer &&
    (getIrregularLabelmapFrames(options.sourceLayer) ?? options.sourceLayer);
  const index = source?.imageIds?.indexOf(current) ?? -1;
  const reference =
    index < 0 ? current : getReferencedImageIdForImageIndex(source, index);
  if (!reference) return [];
  const matches = getLabelmapImageIdsForReferencedImageId(layer, reference);
  if (matches.length || layer.referencedImageIds?.length) return matches;

  // Unreferenced, one-to-one frame lists predate explicit references.
  // Never apply this positional convention to a sparse or referenced mask.
  const paired =
    index >= 0 ? source.imageIds : getViewportImageIds(options.viewport);
  if (paired.length !== images.length) return [];
  const peer = images[paired.indexOf(current)];
  return peer && !cache.getImage(peer)?.referencedImageId ? [peer] : [];
}

function getLabelmapLayerImageId(
  layer: LabelmapLayer,
  options: ResolveLabelmapLayerEditTargetOptions = {}
): string | undefined {
  const matches = matchingFrames(layer, options);
  return matches.length === 1 ? matches[0] : undefined;
}

function resolveLabelmapLayerEditTarget(
  layer: LabelmapLayer,
  options: ResolveLabelmapLayerEditTargetOptions = {}
): LabelmapLayerEditTarget {
  if (editsVolume(layer, options)) {
    const volume = getOrCreateLabelmapVolume(layer, options.viewport);

    return {
      imageData: volume?.imageData as vtkImageData,
      voxelManager: getLabelmapPixels(
        volume,
        options.dimensionGroupNumber ?? options.viewport
      ),
      volume,
    };
  }

  const imageId = getLabelmapLayerImageId(layer, options);
  const image = imageId ? cache.getImage(imageId) : undefined;

  return {
    imageId,
    voxelManager: image?.voxelManager as Types.IVoxelManager<number>,
    image,
  };
}

export {
  beginLabelmapEditTransaction,
  getLabelmapLayerImageId,
  getLockedVoxelsOnOtherLayers,
  getProtectedSegmentIndicesForLayer,
  hasProtectedSegmentOverwrite,
  matchingFrames,
  resolveLabelmapLayerEditTarget,
};
export type {
  BeginLabelmapEditTransactionOptions,
  LabelmapEditTransaction,
  LabelmapLayerEditTarget,
  LockedLabelmapVoxels,
  ResolveLabelmapLayerEditTargetOptions,
};
