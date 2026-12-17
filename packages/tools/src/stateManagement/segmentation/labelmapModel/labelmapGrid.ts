import {
  cache,
  Enums,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { mat4 } from 'gl-matrix';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { getCurrentLabelmapImageIdsForViewport } from '../getCurrentLabelmapImageIdForViewport';
import {
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from './labelmapLayerStore';
import {
  getLabelmapImageIdsForReferencedImageId,
  hasMultipleLabelmapImagesPerReferencedImageId,
} from './labelmapImageIdMapping';
import { getLabelmapPixels } from './dynamicLabelmapVolume';

/** A grid owns its geometry and its pixels. No actor is needed to read or edit it. */
export type LabelmapGrid = {
  imageData: vtkImageData;
  voxelManager: Types.IVoxelManager<number>;
  volume?: Types.IImageVolume;
  imageId?: string;
};

const frames = new WeakMap<Types.IImage, vtkImageData>();
const spatialLayers = new WeakMap<LabelmapLayer, string[]>();

/** Build just the coordinate transform. Never decode RLE or copy the pixels. */
export function frameGeometry(image: Types.IImage): vtkImageData {
  let geometry = frames.get(image);
  if (!geometry) {
    const { dimensions, origin, direction, spacing } =
      utilities.getImageDataMetadata(image);
    geometry = vtkImageData.newInstance();
    geometry.setOrigin(origin);
    geometry.setDimensions(dimensions);
    geometry.setDirection(direction);
    // A single frame uses a unit normal. Rendering epsilon is unsuitable
    // for rounding physical coordinates to a voxel index.
    geometry.setSpacing([spacing[0], spacing[1], 1]);
    frames.set(image, geometry);
  }
  return geometry;
}

// vtkImageData can retain a previous inverse when the new transform is
// singular. Check the forward transform before handing it to an edit tool.
function hasUsableTransform(imageData: vtkImageData): boolean {
  const matrix = imageData.getIndexToWorld?.();
  if (!matrix) return true;
  const determinant = mat4.determinant(matrix);
  return determinant !== 0 && Number.isFinite(determinant);
}

export function volumeGrid(
  volume: Types.IImageVolume,
  viewport?: Types.IViewport
): LabelmapGrid | undefined {
  const voxelManager = getLabelmapPixels(volume, viewport);
  if (volume?.imageData && voxelManager && hasUsableTransform(volume.imageData))
    return { imageData: volume.imageData, voxelManager, volume };
}

/**
 * Use the mask's whole grid whenever it has one. Resolving a single referenced
 * frame first would discard the slice spacing and the adjacent voxels, even
 * when the cursor is between slice centers. Video and independent 2D images
 * can still be edited one frame at a time on the referenced plane.
 */
export function resolveLabelmapGrid(
  segmentation: Segmentation,
  layer: LabelmapLayer,
  viewport?: Types.IViewport,
  needsVolume = false
): LabelmapGrid | undefined {
  if (!layer) return;
  const frame = viewport?.getFrameOfReferenceUID?.();
  const source = segmentation.source?.FrameOfReferenceUID;
  if (frame && source && source !== frame) return;

  const volume = layer.volumeId
    ? getOrCreateLabelmapVolume(layer)
    : getOrCreateDynamicLabelmapVolume(segmentation, layer);
  if (volume) {
    const uid = volume.metadata?.FrameOfReferenceUID;
    if (frame && uid && frame !== uid) return;
    return volumeGrid(volume, viewport);
  }
  if (!layer.imageIds?.length) return;
  const imageId = (viewport as PlanarViewport)?.getCurrentImageId?.();
  const video = viewport?.type === Enums.ViewportType.VIDEO;
  if (
    !video &&
    layer.imageIds.length > 1 &&
    (spatialLayers.get(layer) === layer.imageIds ||
      (utilities.isRegularVolumeGrid(layer.imageIds) &&
        !hasMultipleLabelmapImagesPerReferencedImageId(layer)))
  ) {
    const spatial = getOrCreateLabelmapVolume(layer);
    if (spatial) {
      spatialLayers.set(layer, layer.imageIds);
      return volumeGrid(spatial, viewport);
    }
  }
  if (!needsVolume && (imageId || video)) {
    const matches = video
      ? (getCurrentLabelmapImageIdsForViewport(
          viewport,
          segmentation.segmentationId
        )?.filter((id) => layer.imageIds.includes(id)) ?? [])
      : getLabelmapImageIdsForReferencedImageId(layer, imageId);
    if (matches.length > 1) return;
    if (matches.length === 1) {
      const image = cache.getImage(matches[0]);
      if (!image?.voxelManager) return;
      const imageData = frameGeometry(image);
      if (!hasUsableTransform(imageData)) return;
      const normal = viewport?.getViewReference?.()?.viewPlaneNormal;
      const direction = imageData.getDirection();
      if (
        !normal ||
        Math.abs(
          normal[0] * direction[6] +
            normal[1] * direction[7] +
            normal[2] * direction[8]
        ) >
          1 - 1e-5
      ) {
        return {
          imageId: matches[0],
          imageData,
          voxelManager: image.voxelManager as Types.IVoxelManager<number>,
        };
      }
    }
  }
}

/** Test all axes. An x index past the edge must not wrap into the next row. */
export function labelAt(
  grid: LabelmapGrid,
  world: Types.Point3
): number | undefined {
  // At an exact midpoint, pick the higher mask index regardless of view direction.
  // 3D Slicer's picker does the same on zero-based grids (k = 0.5 picks slice 1).
  const index = utilities.transformWorldToIndex(grid.imageData, world);
  const size = grid.imageData.getDimensions();
  if (index.every((v, i) => v >= 0 && v < size[i]))
    return grid.voxelManager.getAtIJK(index[0], index[1], index[2]);
}
