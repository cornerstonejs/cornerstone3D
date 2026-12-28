import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import { type Types, utilities } from '@cornerstonejs/core';
import type { SliceReader } from '@cornerstonejs/core/utilities/VoxelManager';
import { vec3 } from 'gl-matrix';
import { DIRECTION_ALIGNMENT_TOLERANCE } from '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { getSliceAlongPlane } from '../../../stateManagement/segmentation/labelmapModel/seriesGrid';

const PLANAR_OVERLAY_DEPTH_EPSILON = 1e-4;

type ImageMapperSliceState = {
  xAxis: number;
  yAxis: number;
  sliceAxis: number;
  sliceIndex: number;
};

type SliceRenderingViewport = Types.IViewport & {
  canvas?: HTMLCanvasElement;
  getResolvedView?: () =>
    | {
        toICamera?: () => Pick<
          Types.ICamera,
          'focalPoint' | 'viewPlaneNormal' | 'viewUp'
        >;
      }
    | undefined;
};

/**
 * Moves a labelmap slice actor of a planar viewport along the view normal:
 * onto the view plane, and then one small step nearer to the camera for each
 * slice actor that the viewport draws before it.
 *
 * The slice image lies at the centre of its own slice of voxels. That centre
 * is in front of or behind the view plane when the labelmap and the image
 * under it have different grids, and a slice behind the image fails the depth
 * test and is not drawn. The view is a parallel projection, so the move
 * changes the depth of the slice and not its place on the screen.
 */
function applyPlanarOverlayDepthOffset(
  actor: vtkImageSlice,
  imageData: vtkImageData,
  camera: Pick<Types.ICamera, 'focalPoint' | 'viewPlaneNormal'>,
  overlayOrder: number
): void {
  // The canvas composites its projected slices in draw order.
  if (typeof actor.setPosition !== 'function') return;
  const { focalPoint, viewPlaneNormal } = camera;
  const normalLength = Math.hypot(
    viewPlaneNormal[0],
    viewPlaneNormal[1],
    viewPlaneNormal[2]
  );
  const x = viewPlaneNormal[0] / normalLength;
  const y = viewPlaneNormal[1] / normalLength;
  const z = viewPlaneNormal[2] / normalLength;
  const center = imageData.getCenter();
  const distanceFromViewPlane =
    (center[0] - focalPoint[0]) * x +
    (center[1] - focalPoint[1]) * y +
    (center[2] - focalPoint[2]) * z;
  const offset =
    overlayOrder * PLANAR_OVERLAY_DEPTH_EPSILON - distanceFromViewPlane;

  actor.setPosition(x * offset, y * offset, z * offset);
}

function matchAxis(
  vector: Types.Point3,
  axes: Types.Point3[]
): number | undefined {
  let bestAxis = -1;
  let bestDot = 0;

  axes.forEach((axisVector, axis) => {
    const dot = vec3.dot(
      vector as unknown as vec3,
      axisVector as unknown as vec3
    );

    if (Math.abs(dot) > Math.abs(bestDot)) {
      bestAxis = axis;
      bestDot = dot;
    }
  });

  if (bestAxis === -1 || Math.abs(bestDot) < DIRECTION_ALIGNMENT_TOLERANCE) {
    return;
  }

  return bestAxis;
}

type SliceRenderingCamera = Pick<
  Types.ICamera,
  'focalPoint' | 'viewPlaneNormal' | 'viewUp'
>;

function getSliceRenderingCamera(
  viewport: SliceRenderingViewport
): SliceRenderingCamera | undefined {
  const resolvedCamera = viewport.getResolvedView?.()?.toICamera?.();
  const normalizedResolvedCamera =
    normalizeSliceRenderingCamera(resolvedCamera);

  return normalizedResolvedCamera;
}

function normalizeSliceRenderingCamera(
  camera: unknown
):
  | Pick<Types.ICamera, 'focalPoint' | 'viewPlaneNormal' | 'viewUp'>
  | undefined {
  const candidate = camera as Partial<Types.ICamera> | undefined;
  const focalPoint = toPoint3(candidate?.focalPoint);
  const viewPlaneNormal = toPoint3(candidate?.viewPlaneNormal);
  const viewUp = toPoint3(candidate?.viewUp);

  if (!focalPoint || !viewPlaneNormal || !viewUp) {
    return;
  }

  return {
    focalPoint,
    viewPlaneNormal,
    viewUp,
  };
}

function toPoint3(value: unknown): Types.Point3 | undefined {
  const candidate = value as ArrayLike<number> | undefined;

  if (!candidate || typeof candidate.length !== 'number') {
    return;
  }

  if (candidate.length < 3) {
    return;
  }

  const point = [
    Number(candidate[0]),
    Number(candidate[1]),
    Number(candidate[2]),
  ] as Types.Point3;

  return point.every(Number.isFinite) ? point : undefined;
}

function getVolumeAxes(volume: Types.IImageVolume): Types.Point3[] {
  const { direction } = volume;

  return [
    [direction[0], direction[1], direction[2]],
    [direction[3], direction[4], direction[5]],
    [direction[6], direction[7], direction[8]],
  ] as Types.Point3[];
}

function getSliceState(
  viewport: SliceRenderingViewport,
  volume: Types.IImageVolume,
  camera = getSliceRenderingCamera(viewport)
): ImageMapperSliceState | undefined {
  if (!camera) {
    return;
  }

  const { viewPlaneNormal, viewUp } = camera;
  const xDirection = vec3.normalize(
    vec3.create(),
    vec3.cross(
      vec3.create(),
      viewPlaneNormal as unknown as vec3,
      viewUp as unknown as vec3
    )
  ) as Types.Point3;
  const yDirection = vec3.normalize(
    vec3.create(),
    viewUp as unknown as vec3
  ) as Types.Point3;
  const axes = getVolumeAxes(volume);

  const xAxis = matchAxis(xDirection, axes);
  const yAxis = matchAxis(yDirection, axes);
  const sliceAxis = matchAxis(viewPlaneNormal, axes);

  if (xAxis === undefined || yAxis === undefined || sliceAxis === undefined) {
    return;
  }

  const distinctAxes = new Set([xAxis, yAxis, sliceAxis]);
  if (distinctAxes.size !== 3) {
    return;
  }

  // The pointer and the tools take the same slice.
  const shown = getSliceAlongPlane(volume, camera);
  const sliceIndex = shown?.slice;

  if (
    shown?.axis !== sliceAxis ||
    sliceIndex < 0 ||
    sliceIndex >= volume.dimensions[sliceAxis]
  ) {
    return;
  }

  return { xAxis, yAxis, sliceAxis, sliceIndex };
}

/** The members of a voxel manager that find what holds a slice only once. */
type SliceAccess = Types.IVoxelManager<number> & {
  _getSliceView?: (k: number) => Types.PixelDataTypedArray | undefined;
  _getSliceReader?: (k: number) => SliceReader<number> | null;
};

/**
 * Copies one slice of voxels. Every pane does this at every scroll and at every
 * move of a brush, and a call for each voxel takes longer than all the rest.
 *
 * The camera already orients the slice in the world, so the voxel indices
 * increase along both axes. Reversing a row or column also reverses which label
 * wins when a screen pixel lies exactly between two voxels.
 */
function copySlice(
  voxelManager: SliceAccess,
  dimensions: Types.Point3,
  { xAxis, yAxis, sliceAxis, sliceIndex }: ImageMapperSliceState
): Types.PixelDataTypedArray {
  const [columns, rows] = dimensions;
  const width = dimensions[xAxis];
  const SliceDataConstructor = voxelManager.getConstructor();
  const first: Types.Point3 = [0, 0, 0];
  const end: Types.Point3 = [...dimensions];
  const step: Types.Point3 = [0, 0, 0];

  first[sliceAxis] = sliceIndex;
  end[sliceAxis] = sliceIndex + 1;
  step[xAxis] = 1;
  step[yAxis] = width;

  // Only a slice along the images reads all of one, so only it takes a view.
  const view =
    sliceAxis === 2 ? voxelManager._getSliceView?.(sliceIndex) : undefined;
  const axialReader =
    sliceAxis === 2 && !view
      ? voxelManager._getSliceReader?.(sliceIndex)
      : undefined;
  const frame = view ?? axialReader?.copySlice?.();
  const image = frame?.length === columns * rows ? frame : undefined;

  // A composed slice is already a fresh array. A view belongs to the image.
  if (image && !view && xAxis === 0) return image;
  const pixelData = new SliceDataConstructor(width * dimensions[yAxis]);
  if (image && xAxis === 0) {
    pixelData.set(image);
    return pixelData;
  }

  for (let k = first[2]; k < end[2]; k++) {
    let read =
      sliceAxis === 2 && !view
        ? axialReader
        : voxelManager._getSliceReader?.(k);
    if (image) {
      read = (i, j) => image[j * columns + i];
    } else if (read === null) {
      // The slice has no image.
      continue;
    }

    const runs = read?.getRuns?.();
    if (runs) {
      // The destination starts at zero. A coronal cut needs just one
      // row per image, a sagittal cut just one value per nonempty row.
      const copyRow = (rowStart: number, row: Types.RLERun<number>[]) => {
        const j = rowStart / read.rowLength;
        if (j >= rows) return;
        const offset = j * step[1] + k * step[2];
        for (const run of row) {
          if (run.start >= end[0]) break;
          const start = Math.max(first[0], run.start);
          const last = Math.min(end[0], run.end);
          for (let i = start; i < last; i++) {
            pixelData[offset + i * step[0]] = run.value;
          }
        }
      };
      if (sliceAxis === 1) {
        const row = runs.getRun(sliceIndex, 0);
        if (row) copyRow(sliceIndex * read.rowLength, row);
      } else {
        runs.forEachRow(copyRow);
      }
      continue;
    }

    const array = sliceAxis === 2 ? undefined : read?.getArray?.();

    if (array) {
      // A slice across the images takes one column or one row of each.
      const { rowLength } = read;
      const along = 1 - sliceAxis;
      const [start, stride] =
        sliceAxis === 0 ? [sliceIndex, rowLength] : [sliceIndex * rowLength, 1];

      for (let n = 0; n < dimensions[along]; n++) {
        pixelData[k * step[2] + n * step[along]] = Number(
          array[start + n * stride]
        );
      }
      continue;
    }

    read ??= (i, j) => voxelManager.getAtIJK(i, j, k);

    for (let j = first[1]; j < end[1]; j++) {
      for (let i = first[0]; i < end[0]; i++) {
        pixelData[i * step[0] + j * step[1] + k * step[2]] = Number(read(i, j));
      }
    }
  }

  return pixelData;
}

/**
 * The direction of a row or a column of voxels, turned into the view plane. A
 * labelmap that is tilted against the plane by the rounding of its file would
 * otherwise lie partly behind the image.
 */
function layIntoPlane(
  direction: Types.Point3,
  planeNormal: Types.Point3
): Types.Point3 {
  const laid = vec3.scaleAndAdd(
    vec3.create(),
    direction,
    planeNormal,
    -vec3.dot(direction, planeNormal)
  );

  return vec3.normalize(laid, laid) as Types.Point3;
}

function createSliceImageData(
  volume: Types.IImageVolume,
  viewport: SliceRenderingViewport,
  camera = getSliceRenderingCamera(viewport)
): { imageData: vtkImageData; state: ImageMapperSliceState } | undefined {
  const state = camera && getSliceState(viewport, volume, camera);

  if (!state) {
    return;
  }

  const axisVectors = getVolumeAxes(volume);
  const { dimensions, spacing } = volume;
  const voxelManager = utilities.VoxelManager.forRender(
    utilities.getViewportVolume(viewport, volume).voxelManager
  );
  const width = dimensions[state.xAxis];
  const height = dimensions[state.yAxis];
  const pixelData = copySlice(voxelManager as SliceAccess, dimensions, state);

  const originIndex: Types.Point3 = [0, 0, 0];
  originIndex[state.sliceAxis] = state.sliceIndex;

  const zDirection = vec3.normalize(
    vec3.create(),
    camera.viewPlaneNormal as unknown as vec3
  ) as Types.Point3;
  const xDirection = layIntoPlane(axisVectors[state.xAxis], zDirection);
  const yDirection = layIntoPlane(axisVectors[state.yAxis], zDirection);

  const dataType = vtkDataArray.getDataType(pixelData as never);
  const scalarArray = vtkDataArray.newInstance({
    dataType,
    name: 'Pixels',
    numberOfComponents: 1,
    values: pixelData,
  });

  const imageData = vtkImageData.newInstance();
  imageData.set({ dataType, numberOfComponents: 1 }, true);
  imageData.setDimensions(width, height, 1);
  imageData.setSpacing([spacing[state.xAxis], spacing[state.yAxis], 1]);
  imageData.setDirection(
    new Float32Array([
      ...xDirection,
      ...yDirection,
      zDirection[0],
      zDirection[1],
      zDirection[2],
    ])
  );
  imageData.setOrigin(
    utilities.transformIndexToWorld(volume.imageData, originIndex)
  );
  imageData.getPointData().setScalars(scalarArray);
  imageData.modified();

  return {
    imageData,
    state,
  };
}

export {
  applyPlanarOverlayDepthOffset,
  createSliceImageData,
  getSliceRenderingCamera,
  getSliceState,
  getVolumeAxes,
  matchAxis,
};
export type {
  ImageMapperSliceState,
  SliceRenderingCamera,
  SliceRenderingViewport,
};
