import {
  cache,
  Enums,
  metaData,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { mat4, vec3 } from 'gl-matrix';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { drawsFromVolume } from '../../../internal/viewportDrawing';
import { cutsLabelmapOfOtherImages } from '../helpers/labelmapImageMapperSupport';
import { getCurrentLabelmapImageIdsForViewport } from '../getCurrentLabelmapImageIdForViewport';
import {
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from './labelmapLayerStore';
import {
  forEachLabelmapImageReference,
  getIrregularLabelmapFrames,
  getReferencedImageIdForImageIndex,
  getLabelmapImageIdsForReferencedImageId,
  hasMultipleLabelmapImagesPerReferencedImageId,
} from './labelmapImageIdMapping';
import { labelmapFrameGroup } from './labelmapFrames';
import { getLabelmapPixels } from './dynamicLabelmapVolume';
import { drawsSameGrid, samePlane } from './labelmapReconstruction';
import {
  getFrameIndexAtPlane,
  getUnevenFramesForViewport,
  layFrameOnPlane,
} from './unevenLabelmapFrames';

/** A grid owns its geometry and its pixels. No actor is needed to read or edit it. */
export type LabelmapGrid = {
  imageData: vtkImageData;
  voxelManager: Types.IVoxelManager<number>;
  volume?: Types.IImageVolume;
  imageId?: string;
};

const frames = new WeakMap<Types.IImage, vtkImageData>();
const videoFrames = new WeakMap<Types.IImage, vtkImageData>();
const spatialLayers = new WeakMap<LabelmapLayer, string[]>();

/** Build just the coordinate transform. Never decode RLE or copy the pixels.
 * The world is that of the viewport: a world point of a video is its pixel,
 * whatever size, place and orientation the file gives the frame. */
export function frameGeometry(
  image: Types.IImage,
  viewport?: Types.IViewport
): vtkImageData {
  const isVideo = viewport?.type === Enums.ViewportType.VIDEO;
  const known = isVideo ? videoFrames : frames;
  let geometry = known.get(image);
  if (!geometry) {
    const { dimensions, origin, direction, spacing } =
      utilities.getImageDataMetadata(image);
    geometry = vtkImageData.newInstance();
    geometry.setDimensions(dimensions);
    if (!isVideo) {
      geometry.setOrigin(origin);
      geometry.setDirection(direction);
      // A single frame uses a unit normal. Rendering epsilon is unsuitable
      // for rounding physical coordinates to a voxel index.
      geometry.setSpacing([spacing[0], spacing[1], 1]);
    }
    known.set(image, geometry);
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

export function frameGrid(
  imageId: string,
  viewport?: Types.IViewport
): LabelmapGrid | undefined {
  const image = cache.getImage(imageId);
  if (!image?.voxelManager) return;
  const imageData = frameGeometry(image, viewport);
  if (hasUsableTransform(imageData)) {
    return {
      imageId,
      imageData,
      voxelManager: image.voxelManager as Types.IVoxelManager<number>,
    };
  }
}

/** Other mask planes reached by a sphere swept along the pointer path.
 * A gap contributes no pixels. Keep each frame's own in-plane transform
 * and let the usual brush iterator test the exact voxel centres. */
export function intersectedFrames(
  maskLayer: LabelmapLayer,
  imageId: string,
  centers: Types.Point3[],
  radius: number
): string[] {
  const layer =
    (maskLayer && getIrregularLabelmapFrames(maskLayer)) ?? maskLayer;
  const index = layer?.imageIds?.indexOf(imageId) ?? -1;
  if (
    index < 0 ||
    layer.imageIds.length < 2 ||
    hasMultipleLabelmapImagesPerReferencedImageId(layer)
  )
    return [];
  const ref = getReferencedImageIdForImageIndex(layer, index);
  const group = labelmapFrameGroup(layer, ref);
  const frame = metaData.get('imagePlaneModule', imageId)?.frameOfReferenceUID;
  const result: string[] = [];
  forEachLabelmapImageReference(layer, (reference, id) => {
    if (id === imageId || group !== labelmapFrameGroup(layer, reference))
      return;
    const plane = metaData.get('imagePlaneModule', id);
    const origin = plane?.imagePositionPatient;
    const axes = plane?.imageOrientationPatient;
    if (!origin || !axes || plane.frameOfReferenceUID !== frame) return;
    const normal = vec3.cross([0, 0, 0], axes.slice(0, 3), axes.slice(3, 6));
    const length = vec3.length(normal);
    if (!length) return;
    const offset = vec3.dot(normal, origin);
    let min = Infinity,
      max = -Infinity;
    for (const point of centers) {
      const d = (vec3.dot(normal, point) - offset) / length;
      min = Math.min(min, d);
      max = Math.max(max, d);
    }
    if (min <= radius && max >= -radius) result.push(reference);
  });
  return result;
}

/**
 * Use the mask's whole grid whenever it has one. Resolving a single referenced
 * frame first would discard the slice spacing and the adjacent voxels, even
 * when the cursor is between slice centers. Video and independent 2D images
 * can still be edited one frame at a time on the referenced plane. The grid
 * of a volume over images that are not one regular grid is a reconstruction,
 * so it stands for the frames only in a pane of that reconstruction.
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
    const frames = layer.volumeId && getIrregularLabelmapFrames(layer);
    // Slice k of a pane on the same reconstruction draws the image of frame k.
    if (!frames || drawsSameGrid(volume, frames.referencedImageIds, viewport))
      return volumeGrid(volume, viewport);
    // Elsewhere the grid puts a frame off the plane of its image. Only the
    // frame of the image on display has a known place, and a current image
    // of another volume is only a nearest reference. Ask how the pane draws:
    // `getVolumeId()` also names the volume of images drawn as they are.
    if (needsVolume || drawsFromVolume(viewport)) return;
    const imageId = (viewport as PlanarViewport)?.getCurrentImageId?.();
    const matches = imageId
      ? getLabelmapImageIdsForReferencedImageId(frames, imageId)
      : [];
    if (matches.length === 1 && samePlane(matches[0], imageId))
      return alignedFrameGrid(matches[0], viewport);
    return;
  }
  if (!layer.imageIds?.length) return;
  const imageId = (viewport as PlanarViewport)?.getCurrentImageId?.();
  const video = viewport?.type === Enums.ViewportType.VIDEO;
  if (
    !video &&
    layer.imageIds.length > 1 &&
    (spatialLayers.get(layer) === layer.imageIds ||
      !hasMultipleLabelmapImagesPerReferencedImageId(layer))
  ) {
    const spatial = getOrCreateLabelmapVolume(layer, viewport);
    if (spatial) {
      spatialLayers.set(layer, layer.imageIds);
      return volumeGrid(spatial, viewport);
    }
    // A current image ID on a reconstruction is only a nearest reference.
    // Without a matching grid a frame edit could be written invisibly.
    if (drawsFromVolume(viewport))
      return needsVolume ? undefined : shownFrameGrid(layer, viewport);
  }
  if (!needsVolume && (imageId || video)) {
    const matches = video
      ? (getCurrentLabelmapImageIdsForViewport(
          viewport,
          segmentation.segmentationId
        )?.filter((id) => layer.imageIds.includes(id)) ?? [])
      : getLabelmapImageIdsForReferencedImageId(layer, imageId);
    if (matches.length === 1) return alignedFrameGrid(matches[0], viewport);
    // On the images that a mask is made on, an image without one has nothing to
    // edit: the pane pairs them, and shows no other mask image there.
    if (!matches.length && cutsLabelmapOfOtherImages(viewport, segmentation))
      return shownFrameGrid(layer, viewport);
  }
}

/**
 * The frame of a mask of a series with missing or uneven slices that a pane of
 * another series draws, on the plane where it draws it.
 */
function shownFrameGrid(
  layer: LabelmapLayer,
  viewport: Types.IViewport
): LabelmapGrid | undefined {
  const camera = (viewport as Partial<PlanarViewport> | undefined)
    ?.getResolvedView?.()
    ?.toICamera?.();
  const shown =
    camera?.focalPoint &&
    camera.viewPlaneNormal &&
    getUnevenFramesForViewport(layer, viewport);
  const index = shown && getFrameIndexAtPlane(layer, shown, viewport, camera);
  const imageId = shown?.imageIds[index];
  const image = imageId && cache.getImage(imageId);
  // A merged image shows several mask images, and cannot say which one to edit.
  if (!image?.voxelManager || !layer.imageIds.includes(imageId)) return;
  const { origin, direction, spacing } = layFrameOnPlane(
    shown.sources[index],
    camera
  );
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions([image.columns, image.rows, 1]);
  imageData.setOrigin(origin);
  imageData.setDirection(direction);
  imageData.setSpacing([spacing[0], spacing[1], 1]);
  return {
    imageId,
    imageData,
    voxelManager: image.voxelManager as Types.IVoxelManager<number>,
  };
}

/** A frame grid, when the pane looks at that frame along its normal. */
function alignedFrameGrid(
  imageId: string,
  viewport?: Types.IViewport
): LabelmapGrid | undefined {
  const grid = frameGrid(imageId, viewport);
  if (!grid) return;
  const normal = viewport?.getViewReference?.()?.viewPlaneNormal;
  const direction = grid.imageData.getDirection();
  if (
    !normal ||
    Math.abs(
      normal[0] * direction[6] +
        normal[1] * direction[7] +
        normal[2] * direction[8]
    ) >
      1 - 1e-5
  ) {
    return grid;
  }
}

/**
 * The index of a point in the grid, undefined outside it. Test all axes: an x
 * index past the edge must not wrap into the next row.
 */
export function indexInGrid(
  grid: LabelmapGrid,
  world: Types.Point3
): Types.Point3 | undefined {
  // At an exact midpoint, pick the higher mask index regardless of view direction.
  // 3D Slicer's picker does the same on zero-based grids (k = 0.5 picks slice 1).
  const index = utilities.transformWorldToIndex(grid.imageData, world);
  const size = grid.imageData.getDimensions();
  if (index.every((v, i) => v >= 0 && v < size[i])) return index;
}

/** The label at a point. An unpainted voxel can read undefined, as outside. */
export function labelAt(
  grid: LabelmapGrid,
  world: Types.Point3
): number | undefined {
  const index = indexInGrid(grid, world);
  if (index) return grid.voxelManager.getAtIJK(index[0], index[1], index[2]);
}
