import {
  cache,
  Enums,
  metaData,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import type { ViewedPlane } from '@cornerstonejs/core/utilities/imagesByPlace';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { mat4, vec3 } from 'gl-matrix';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import { drawsFromVolume } from '../../../internal/viewportDrawing';
import {
  forEachLabelmapImageReference,
  getIrregularLabelmapFrames,
  getReferencedImageIdForImageIndex,
  hasMultipleLabelmapImagesPerReferencedImageId,
} from './labelmapImageIdMapping';
import { labelmapFrameGroup } from './labelmapFrames';
import { getLabelmapPixels } from './dynamicLabelmapVolume';
import { layFrame } from './laidFrame';
import { sourceSlabThickness } from '../helpers/sourceSlabThickness';
import { getSliceAlongPlane } from './seriesGrid';
import { drawsItsImages } from './mergedLabelmap';
import {
  getPlaneOfPane,
  getShownLabelmap,
  type ShownLabelmap,
} from './shownLabelmap';

/** A grid owns its geometry and its pixels. No actor is needed to read or edit it. */
export type LabelmapGrid = {
  imageData: vtkImageData;
  voxelManager: Types.IVoxelManager<number>;
  volume?: Types.IImageVolume;
  imageId?: string;
  /** Moves a point of the pane onto the slice of voxels that the pane shows
   * (`getSliceAlongPlane`). Leaves a point off the plane where it is. */
  toShownSlice?: (point: Types.Point3) => Types.Point3;
};

const frames = new WeakMap<Types.IImage, vtkImageData>();
const videoFrames = new WeakMap<Types.IImage, vtkImageData>();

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
 * The voxels that a pane shows of a layer of a mask (`getShownLabelmap`), to read
 * them. It is the whole grid of the mask when it has one, because resolving a
 * single frame would discard the slices beside it, also when the cursor is
 * between slice centers. Else it is the mask image on the plane, where the pane
 * draws it. Undefined where the pane shows none.
 */
export function shownLabelmapGrid(
  segmentation: Segmentation,
  layer: LabelmapLayer | undefined,
  viewport?: Types.IViewport
): LabelmapGrid | undefined {
  const plane = viewport && getPlaneOfPane(viewport);
  const shown = getShownLabelmap(segmentation, layer, viewport, plane);

  return shown && gridOf(segmentation, shown, viewport, plane);
}

/**
 * The same voxels, for an edit. Several mask images of one source image cannot
 * say which of them an edit is about (`prepareTarget`).
 */
export function resolveLabelmapGrid(
  segmentation: Segmentation,
  layer: LabelmapLayer | undefined,
  viewport?: Types.IViewport
): LabelmapGrid | undefined {
  const plane = viewport && getPlaneOfPane(viewport);
  const shown = getShownLabelmap(segmentation, layer, viewport, plane);
  const { volume, imageIds } = shown ?? {};

  if (!volume || !drawsItsImages(volume)) {
    return imageIds?.length > 1 && !volume
      ? undefined
      : shown && gridOf(segmentation, shown, viewport, plane);
  }

  return imageIds?.length === 1
    ? gridOf(segmentation, { ...shown, volume: undefined }, viewport, plane)
    : undefined;
}

function gridOf(
  segmentation: Segmentation,
  shown: ShownLabelmap,
  viewport: Types.IViewport | undefined,
  plane: ViewedPlane | undefined
): LabelmapGrid | undefined {
  const { volume, drawnImageId, source } = shown;
  if (volume) {
    const grid = volumeGrid(volume, viewport);
    return (
      grid && {
        ...grid,
        toShownSlice: moverToShownSlice(segmentation, volume, viewport, plane),
      }
    );
  }
  // On the image itself, the mask image lies where it is.
  if (
    !drawsFromVolume(viewport) &&
    (viewport as PlanarViewport).getCurrentImageId?.() === source
  )
    return alignedFrameGrid(drawnImageId, viewport);

  const laid = plane && layFrame(shown, plane);
  const voxelManager = cache.getImage(drawnImageId)
    ?.voxelManager as Types.IVoxelManager<number>;

  return laid && voxelManager
    ? { imageId: drawnImageId, imageData: laid.imageData, voxelManager }
    : undefined;
}

/** How far a point may lie off the plane of a pane to be a point of it, as a part
 * of the distance between two slices. */
const ON_PLANE = 0.01;

function moverToShownSlice(
  segmentation: Segmentation,
  volume: Types.IImageVolume,
  viewport: Types.IViewport | undefined,
  plane: ViewedPlane | undefined
): LabelmapGrid['toShownSlice'] {
  const shown = plane && getSliceAlongPlane(volume, plane);

  // A slab shows many slices.
  if (!shown || sourceSlabThickness(viewport, segmentation) > 0) return;

  const { axis, slice } = shown;
  const { focalPoint, viewPlaneNormal } = plane;

  return (point) => {
    const offset = vec3.sub([0, 0, 0], point, focalPoint);

    if (
      Math.abs(vec3.dot(offset, viewPlaneNormal)) >
      ON_PLANE * volume.spacing[axis]
    )
      return point;

    const index = utilities.transformWorldToIndexContinuous(
      volume.imageData,
      point
    ) as Types.Point3;

    index[axis] = slice;

    return utilities.transformIndexToWorld(volume.imageData, index);
  };
}

/** A frame grid, when the pane looks at that frame along its normal. */
function alignedFrameGrid(
  imageId: string,
  viewport: Types.IViewport
): LabelmapGrid | undefined {
  const grid = frameGrid(imageId, viewport);
  if (!grid) return;
  const normal = viewport.getViewReference?.()?.viewPlaneNormal;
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
  // At an exact midpoint, pick the higher mask index regardless of view direction,
  // as the drawing does. 3D Slicer's picker does the same on zero-based grids
  // (k = 0.5 picks slice 1).
  const index = utilities.transformWorldToIndex(
    grid.imageData,
    grid.toShownSlice?.(world) ?? world
  );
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
