import {
  cache,
  Enums,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { getCurrentLabelmapImageIdsForViewport } from '../getCurrentLabelmapImageIdForViewport';
import {
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from './labelmapLayerStore';
import { getLabelmapImageIdsForReferencedImageId } from './labelmapImageIdMapping';
import { getLabelmapPixels } from './dynamicLabelmapVolume';

/** A grid owns its geometry and its pixels. No actor is needed to read or edit it. */
export type LabelmapGrid = {
  imageData: vtkImageData;
  voxelManager: Types.IVoxelManager<number>;
  volume?: Types.IImageVolume;
  imageId?: string;
};

const frames = new WeakMap<Types.IImage, vtkImageData>();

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

export function volumeGrid(
  volume: Types.IImageVolume,
  viewport?: Types.IViewport
): LabelmapGrid | undefined {
  const voxelManager = getLabelmapPixels(volume, viewport);
  if (volume?.imageData && voxelManager)
    return { imageData: volume.imageData, voxelManager, volume };
}

/**
 * Prefer an explicit spatial mask. A stack of masks can be edited one frame
 * at a time on the referenced plane. For a different plane or a 3D operation
 * it must define a regular grid. Do not substitute the first available frame.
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
  if (
    video ||
    layer.imageIds.length < 2 ||
    !utilities.isRegularVolumeGrid(layer.imageIds)
  )
    return;
  const spatial = getOrCreateLabelmapVolume(layer);
  return spatial && volumeGrid(spatial, viewport);
}

/** Test all axes. An x index past the edge must not wrap into the next row. */
export function labelAt(
  grid: LabelmapGrid,
  world: Types.Point3
): number | undefined {
  const index = utilities.transformWorldToIndex(grid.imageData, world);
  const size = grid.imageData.getDimensions();
  if (index.every((v, i) => v >= 0 && v < size[i]))
    return grid.voxelManager.getAtIJK(index[0], index[1], index[2]);
}
