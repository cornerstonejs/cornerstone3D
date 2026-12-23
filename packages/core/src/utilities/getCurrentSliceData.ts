import { mat4, vec3 } from 'gl-matrix';
import { EPSILON } from '../constants';
import type {
  IImageData,
  Mat3,
  PixelDataTypedArray,
  Point2,
  Point3,
} from '../types';
import type PlanarViewport from '../RenderingEngine/Viewports/Planar/PlanarViewport';
import { readContentMode } from '../internal/viewportContentMode';
import { getNearestGridSlice } from './volumeSliceGrid';

/** A voxel axis that a view runs along (`sign` 1) or against (`sign` -1). */
type ViewAxis = { axis: number; sign: number };

/**
 * The voxel axis of image data that a world direction runs along. Undefined
 * for a direction between the axes. The angle that still counts as along an
 * axis is less than half a pixel over a slice of 500 pixels.
 */
function getViewAxis(
  direction: Mat3 | ArrayLike<number>,
  worldDirection: vec3
): ViewAxis | undefined {
  const unit = vec3.normalize(vec3.create(), worldDirection);
  const cosines = [0, 1, 2].map(
    (axis) =>
      unit[0] * direction[3 * axis] +
      unit[1] * direction[3 * axis + 1] +
      unit[2] * direction[3 * axis + 2]
  );
  const axis = cosines.findIndex((cosine) => Math.abs(cosine) > 0.5);
  const isAlongAxis =
    axis >= 0 &&
    cosines.every(
      (cosine, other) => other === axis || Math.abs(cosine) <= EPSILON
    );

  return isAlongAxis ? { axis, sign: Math.sign(cosines[axis]) } : undefined;
}

/**
 * Puts the pixels of a slice, stored with the lower voxel axis running
 * fastest, in the order of the view: from its top left, row by row. Gives the
 * stored pixels themselves, not a copy, when that is their order already.
 */
function toViewOrder(
  stored: PixelDataTypedArray,
  row: ViewAxis,
  column: ViewAxis,
  width: number,
  height: number
): PixelDataTypedArray {
  const isTransposed = row.axis > column.axis;

  if (!isTransposed && row.sign > 0 && column.sign > 0) {
    return stored;
  }

  const components = stored.length / (width * height);
  // How far apart two neighbours of a row and of a column of the view are.
  const right = (isTransposed ? height : 1) * row.sign;
  const down = (isTransposed ? 1 : width) * column.sign;
  const topLeft =
    (right < 0 ? (width - 1) * -right : 0) +
    (down < 0 ? (height - 1) * -down : 0);
  const pixels = new (stored.constructor as Uint8ArrayConstructor)(
    stored.length
  );

  for (let y = 0, target = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = (topLeft + y * down + x * right) * components;

      for (let i = 0; i < components; i++) {
        pixels[target++] = stored[source + i];
      }
    }
  }

  return pixels;
}

/**
 * The index along a voxel axis of the slice of a volume on display. Halfway
 * between two slices it is the one that the slice grid gives.
 */
function getVoxelSliceIndex(
  viewport: PlanarViewport,
  axis: number,
  { imageData, direction, dimensions }: IImageData
): number {
  const { focalPoint, viewPlaneNormal } = viewport
    .getResolvedView()
    .toICamera();
  const position = imageData.worldToIndex(focalPoint)[axis];
  // The grid counts along the normal, which can run against the axis.
  const sign = getViewAxis(direction, viewPlaneNormal as vec3)?.sign ?? 1;
  const sliceIndex =
    sign * getNearestGridSlice({ start: 0, step: 1 }, sign * position);

  return Math.min(Math.max(sliceIndex, 0), dimensions[axis] - 1);
}

/**
 * The slice that a viewport shows, of a volume or of a stack, where the slice
 * is the image on display. It is the full slice, not only the part of it that
 * the zoom leaves visible.
 *
 * The pixels are in the order of the view, also when it is flipped or turned
 * by 90 degrees: the first pixel is the top left of the slice on the screen.
 * So the pixel `[x, y]`, at `y * width + x`, is the voxel `[x, y, 0]` times
 * `sliceToIndexMatrix` of the image data of the viewport. A colour slice has
 * the values of a pixel next to each other.
 *
 * A view that is oblique to the voxels, or turned by another angle, has no
 * such rows and columns: then it throws.
 *
 * @param viewport - A viewport that shows a volume or a stack
 * @returns The pixels, their number per row and column, and the matrices from
 * slice pixels to the index space of the image data and back. Do not write to
 * the pixels: for a stack they can be those of the image itself.
 */
function getCurrentSliceData(viewport: PlanarViewport) {
  const { width: canvasWidth, height: canvasHeight } = viewport.getCanvas();
  const image = viewport.getImageData() as IImageData;
  const { dimensions, direction } = image;
  const corner = viewport.canvasToWorld([0, 0]);
  const axisToward = (canvasPoint: Point2) =>
    getViewAxis(
      direction,
      vec3.sub(vec3.create(), viewport.canvasToWorld(canvasPoint), corner)
    );
  const row = axisToward([canvasWidth, 0]);
  const column = axisToward([0, canvasHeight]);

  if (!row || !column) {
    throw new Error(
      'getCurrentSliceData is not available for rotate/oblique viewports'
    );
  }

  const width = dimensions[row.axis];
  const height = dimensions[column.axis];
  const slicePlane = 3 - row.axis - column.axis;
  const isStack = readContentMode(viewport) === 'stack';
  const sliceIndex = isStack
    ? 0
    : getVoxelSliceIndex(viewport, slicePlane, image);
  // The scalar data of a volume are made anew, whole, at every read.
  const stored = isStack
    ? image.scalarData
    : (image.voxelManager.getSliceData({
        sliceIndex,
        slicePlane,
      }) as PixelDataTypedArray);

  const xVector: Point3 = [0, 0, 0];
  const yVector: Point3 = [0, 0, 0];
  const firstPixel: Point3 = [0, 0, 0];

  xVector[row.axis] = row.sign;
  yVector[column.axis] = column.sign;
  firstPixel[row.axis] = row.sign > 0 ? 0 : width - 1;
  firstPixel[column.axis] = column.sign > 0 ? 0 : height - 1;
  firstPixel[slicePlane] = sliceIndex;

  const [zx, zy, zz] = vec3.cross(vec3.create(), xVector, yVector);
  const sliceToIndexMatrix = mat4.fromValues(
    ...xVector,
    0,
    ...yVector,
    0,
    zx,
    zy,
    zz,
    0,
    ...firstPixel,
    1
  );

  return {
    width,
    height,
    scalarData: toViewOrder(stored, row, column, width, height),
    sliceToIndexMatrix,
    indexToSliceMatrix: mat4.invert(mat4.create(), sliceToIndexMatrix),
  };
}

export { getCurrentSliceData as default, getCurrentSliceData };
