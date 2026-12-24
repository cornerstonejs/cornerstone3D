import {
  cache,
  utilities,
  Enums,
  type VideoViewport,
  type Types,
  type PlanarViewport,
} from '@cornerstonejs/core';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { LabelmapToolOperationDataAny } from '../../../../types/LabelmapToolOperationData';
import type { VolumePreparation } from '../BrushStrategy';
import { frameReferenceOf } from '../../../../internal/frameStroke';
import {
  resolveLabelmapForSegment,
  getLabelmapLayerImageId,
} from '../../../../stateManagement/segmentation/labelmapModel';
import { getIrregularLabelmapFrames } from '../../../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { getSegmentation } from '../../../../stateManagement/segmentation/getSegmentation';
import {
  frameGeometry,
  frameGrid,
  volumeGrid,
  resolveLabelmapGrid,
  type LabelmapGrid,
} from '../../../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import { samePlane } from '../../../../stateManagement/segmentation/labelmapModel/labelmapReconstruction';
import { getReferenceVolumeForSegmentationVolume } from '../../../../utilities/segmentation/getReferenceVolumeForSegmentationVolume';
import { getReferenceVolumeForSegmentation } from '../../../../utilities/segmentation/getReferenceVolumeForSegmentation';

/**
 * Data that brush / labelmap strategies need from the cache for one edit.
 *
 * Explicit so `declaration` emit does not try to name VTK `ImageData` through
 * `@cornerstonejs/core/node_modules/...` (TS2742).
 */
export type StrategyData = {
  imageId?: string;
  volumeId?: string;
  segmentationImageData: vtkImageData;
  /**
   * Volume voxel managers still expose the recorded-write `boundsIJK` field
   * that {@link getStatistics} reads; keep it on the type so declaration emit
   * does not collapse to a bare {@link Types.IVoxelManager}.
   */
  segmentationVoxelManager: Types.IVoxelManager<number> & {
    boundsIJK?: Types.BoundsIJK;
  };
  segmentationScalarData: unknown;
  imageScalarData: unknown;
  imageVoxelManager:
    | Types.IVoxelManager<number>
    | Types.IVoxelManager<Types.RGB>
    | undefined;
  imageData: vtkImageData | null | undefined;
  /** The volume of `imageVoxelManager`, at the phase on display. */
  imageVolume?: Types.IImageVolume;
  /** See `LabelmapGrid.toShownSlice`. */
  toShownSlice?: (point: Types.Point3) => Types.Point3;
};

type Input = LabelmapToolOperationDataAny & {
  volumeId?: string;
  imageId?: string;
  referencedVolumeId?: string;
  configuration?: { threshold?: { volumeId?: string } };
  selection?: unknown;
};

type Preparation = {
  ensureSegmentationVolumeFor3DManipulation?: (data: VolumePreparation) => void;
  ensureImageVolumeFor3DManipulation?: (data: VolumePreparation) => void;
};

function editGrid(
  data: Input,
  viewport: Types.IViewport,
  frameReference?: string
): LabelmapGrid | undefined {
  // Workers supply an explicit layer. A pointer gesture can split its
  // backing layer between calls, so resolve its current binding each time.
  const mask =
    !data.selection &&
    data.segmentationId &&
    getSegmentation(data.segmentationId);
  const layer =
    mask &&
    data.segmentIndex > 0 &&
    resolveLabelmapForSegment(mask, data.segmentIndex);
  if (frameReference) {
    const imageId =
      layer && getLabelmapLayerImageId(layer, { imageId: frameReference });
    return imageId && frameGrid(imageId, viewport);
  }
  if (layer) {
    const grid = resolveLabelmapGrid(mask, layer, viewport);
    if (data.volumeId && !grid?.volume) return;
    const frames =
      layer.imageIds ?? getIrregularLabelmapFrames(layer)?.imageIds;
    if (
      data.imageId &&
      grid?.imageId &&
      frames?.includes(data.imageId) &&
      data.imageId !== grid.imageId
    )
      return;
    return grid;
  }
  if (data.volumeId)
    return volumeGrid(cache.getVolume(data.volumeId), viewport);
  const frame = data.imageId && cache.getImage(data.imageId);
  if (frame?.voxelManager)
    return {
      imageId: data.imageId,
      imageData: frameGeometry(frame, viewport),
      voxelManager: frame.voxelManager as Types.IVoxelManager<number>,
    };
}

/** Resolve intensity separately. Geometry-only edits have no intensity dependency. */
export function getStrategyData({
  operationData: data,
  viewport,
  strategy,
}: {
  operationData: Input;
  viewport?: Types.IViewport;
  strategy: Preparation;
}): StrategyData | null {
  if (!data) return null;
  const frameReference = frameReferenceOf(data);
  const mask = editGrid(data, viewport, frameReference);
  if (!mask) return null;
  const image = mask.imageId && cache.getImage(mask.imageId);
  const sourceId =
    data.configuration?.threshold?.volumeId ?? data.referencedVolumeId;
  const reference = sourceId
    ? cache.getVolume(sourceId)
    : mask.volume &&
      (getReferenceVolumeForSegmentationVolume(mask.volume.volumeId) ??
        // A grid derived from individual frames may be the first volume
        // created. Only an intensity-dependent edit needs the source grid.
        (data.configuration?.threshold && data.segmentationId
          ? getReferenceVolumeForSegmentation(data.segmentationId, {
              viewport,
              segmentIndex: data.segmentIndex,
            })
          : undefined));
  const source = reference && utilities.getViewportVolume(viewport, reference);
  let imageVoxelManager =
    source?.voxelManager as StrategyData['imageVoxelManager'];
  let imageData = source?.imageData;
  let sourceFrame: Types.IImage;
  if (!source && !sourceId) {
    if (strategy.ensureImageVolumeFor3DManipulation && !image) {
      const preparation: VolumePreparation = {
        operationData: { ...data },
        viewport: viewport as PlanarViewport,
      };
      strategy.ensureImageVolumeFor3DManipulation(preparation);
      imageVoxelManager = preparation.operationData.imageVoxelManager;
      imageData = preparation.operationData.imageData;
    } else if (
      viewport?.type === Enums.ViewportType.VIDEO &&
      data.configuration?.threshold
    ) {
      // Video intensity belongs to the decoded frame at the current time.
      // Both grids are expressed in video pixels. A frame can have no image
      // loader entry, unlike a DICOM frame.
      const frame = (viewport as VideoViewport).getImageData();
      const [width, height] = mask.imageData.getDimensions();
      const pixels = frame?.voxelManager;
      if (pixels?.dimensions[0] !== width || pixels.dimensions[1] !== height)
        return null;
      imageVoxelManager = pixels;
      imageData = mask.imageData;
    } else if (image) {
      const id =
        frameReference ??
        image.referencedImageId ??
        (viewport as PlanarViewport)?.getCurrentImageId?.();
      sourceFrame = id && cache.getImage(id);
      if (sourceFrame) {
        imageVoxelManager = sourceFrame.voxelManager;
        // The mask image can show on the plane of another series, beside its own
        // place. Its source goes with it.
        imageData = samePlane(mask.imageId, sourceFrame.imageId)
          ? mask.imageData
          : frameGeometry(sourceFrame, viewport);
      }
    }
  }
  if (
    (data.selection ||
      data.configuration?.threshold ||
      strategy.ensureImageVolumeFor3DManipulation) &&
    !imageVoxelManager
  )
    return null;
  if (
    source?.metadata?.FrameOfReferenceUID &&
    mask.volume?.metadata?.FrameOfReferenceUID &&
    source.metadata.FrameOfReferenceUID !==
      mask.volume.metadata.FrameOfReferenceUID &&
    data.configuration?.threshold
  )
    return null;
  return {
    segmentationImageData: mask.imageData,
    segmentationVoxelManager: mask.voxelManager,
    // Accessing getPixelData eagerly would expand an entire RLE frame on every move.
    get segmentationScalarData() {
      return image?.getPixelData?.() ?? null;
    },
    get imageScalarData() {
      return sourceFrame?.getPixelData?.() ?? null;
    },
    imageVoxelManager,
    imageData,
    imageVolume: source,
    toShownSlice: mask.toShownSlice,
    imageId: mask.imageId,
    volumeId: mask.volume?.volumeId,
  };
}
