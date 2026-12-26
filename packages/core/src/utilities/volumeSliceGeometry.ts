import { vec3 } from 'gl-matrix';
import VoxelStatistics from '../enums/VoxelStatistics';
import type { ICamera, IImageVolume, Point2, Point3 } from '../types';
import getEffectiveSpacingAlongDirection from './getEffectiveSpacingAlongDirection';
import { getSlabPolygon } from '../internal/slabFootprint';
import transformIndexToWorld from './transformIndexToWorld';
import { transformWorldToIndexContinuous } from './transformWorldToIndex';

/**
 * The largest width or height of an oblique slice when the caller gives no
 * maxSize: 2048, a 2D texture size that every WebGL device can hold. A render
 * path passes the real limit of its draw step, so that a slice is not made
 * coarser than the voxels.
 */
const DEFAULT_MAX_SLICE_SIZE = 2048;
const SLICE_INDEX_EPSILON = 1e-6;
const MINIMUM_PLANE_INTERSECTION_POINTS = 3;
const EXACT_SLICE_ALIGNMENT = 1 - 1e-8;

/**
 * The part of a pixel at the side of a slab that needs no pixel of its own:
 * far less than a pixel shows, and far more than rounding leaves.
 */
const COVERED_PIXEL_PART = 1e-3;

/**
 * The shortest cross product of the k axis and the view normal that still
 * gives the row direction of an oblique slice. Any view that is not along k
 * gives a far longer one, since a view within about 1e-4 radians of a slice of
 * voxels is not oblique.
 */
const ROW_DIRECTION_EPSILON = 1e-6;

type VolumeSliceCamera = Pick<
  ICamera,
  'focalPoint' | 'viewPlaneNormal' | 'viewUp'
>;

type VolumeSliceGeometry = {
  /** World position of the centre of the first pixel. */
  origin: Point3;
  /** Unit vector along a row of the slice. */
  xDirection: Point3;
  /** Unit vector from one row to the next. */
  yDirection: Point3;
  /** Unit vector along the view plane normal. */
  zDirection: Point3;
  /** World size of one pixel along x and along y. */
  spacing: Point2;
  width: number;
  height: number;
  /** Index of the nearest slice of voxels, as the labelmap code computes it today. */
  sliceIndex: number;
};

type VolumeSliceGeometryOptions = {
  /**
   * When the view normal follows a volume axis: true puts the slice on the centre of the
   * nearest slice of voxels (what labelmaps do today), false keeps it on the plane of
   * the focal point. Default true.
   */
  snapToSlice?: boolean;
  /** World size of a pixel of an oblique slice. Default: the voxel size along each direction. */
  pixelSpacing?: number;
  /**
   * Largest width or height in pixels of an oblique slice. Default 2048 (see
   * DEFAULT_MAX_SLICE_SIZE); a render path passes the limit of its draw step.
   */
  maxSize?: number;
};

type SliceVolume = Pick<
  IImageVolume,
  'dimensions' | 'direction' | 'spacing' | 'imageData'
>;

/**
 * Returns an empty vector that holds double precision numbers. A vector from
 * vec3.create() holds single precision, which is too coarse for a world
 * position and for the test of an exact alignment.
 */
function createVector(): vec3 {
  return [0, 0, 0] as unknown as vec3;
}

/**
 * Returns the unit vectors of the volume axes i, j and k in world space.
 */
function getVolumeAxes(volume: Pick<SliceVolume, 'direction'>): Point3[] {
  const { direction } = volume;

  return [
    [direction[0], direction[1], direction[2]],
    [direction[3], direction[4], direction[5]],
    [direction[6], direction[7], direction[8]],
  ] as Point3[];
}

/**
 * Returns the volume axis that the view normal follows so closely that the
 * view plane stays inside one slice of voxels across the whole volume.
 * Returns undefined for any other view, also for a view with a small tilt
 * against the slices, which has to be sampled on its own plane. The view
 * normal does not need to be a unit vector.
 *
 * The candidate is the axis with the largest absolute dot product with the
 * normal. A slice of voxels along that axis (one index on it) is the plane of
 * the two other axes, whose normal is their cross product, which is the axis
 * itself only when the axes are at right angles. So the candidate is accepted
 * when the normalized dot product of the view normal and that cross product
 * is at least EXACT_SLICE_ALIGNMENT, for either sign. For a volume whose axes
 * are not orthogonal, a view along an axis is then not a slice of voxels, and
 * a view across the two other axes is.
 */
function getExactSliceAxis(
  volume: SliceVolume,
  viewPlaneNormal: Point3
): number | undefined {
  const normal = vec3.normalize(
    createVector(),
    viewPlaneNormal as unknown as vec3
  );
  const axes = getVolumeAxes(volume);
  const dots = axes.map((axis) =>
    Math.abs(vec3.dot(normal, axis as unknown as vec3))
  );
  const sliceAxis = dots.indexOf(Math.max(...dots));
  const [firstOtherAxis, secondOtherAxis] = [0, 1, 2].filter(
    (axis) => axis !== sliceAxis
  );
  const sliceNormal = vec3.cross(
    createVector(),
    axes[firstOtherAxis] as unknown as vec3,
    axes[secondOtherAxis] as unknown as vec3
  );
  const sliceNormalLength = vec3.length(sliceNormal);

  if (!(dots[sliceAxis] > 0) || !(sliceNormalLength > 0)) {
    return;
  }

  return Math.abs(vec3.dot(normal, sliceNormal)) / sliceNormalLength >=
    EXACT_SLICE_ALIGNMENT
    ? sliceAxis
    : undefined;
}

/**
 * Whether the rays along a view normal follow a volume axis, so that each of
 * them keeps its place between the faces of the two other axes, at any depth.
 * With gantry tilt the normal of the acquired plane does not: it crosses the
 * frames, but the frames lie shifted against each other.
 *
 * @param axis - The axis of `getExactSliceAxis`, if any
 * @internal
 */
function isRayAlongAxis(
  volume: Pick<SliceVolume, 'direction'>,
  viewPlaneNormal: Point3,
  axis: number | undefined
): boolean {
  if (axis === undefined) {
    return false;
  }

  const normal = vec3.normalize(
    createVector(),
    viewPlaneNormal as unknown as vec3
  );
  const alongAxis = getVolumeAxes(volume)[axis] as unknown as vec3;

  return Math.abs(vec3.dot(normal, alongAxis)) >= EXACT_SLICE_ALIGNMENT;
}

/**
 * Returns the point reached from a start point after a step along a direction.
 */
function stepAlong(start: Point3, direction: Point3, distance: number): Point3 {
  return vec3.scaleAndAdd(
    createVector(),
    start as unknown as vec3,
    direction as unknown as vec3,
    distance
  ) as Point3;
}

/**
 * The corners of the box that holds every voxel of the volume, in world space,
 * by corner number: bit 0 for the far side of i, bit 1 for j, bit 2 for k.
 */
function getVolumeBoxCorners(volume: SliceVolume): Point3[] {
  const { dimensions, imageData } = volume;

  return [0, 1, 2, 3, 4, 5, 6, 7].map(
    (corner) =>
      transformIndexToWorld(imageData, [
        corner & 1 ? dimensions[0] - 0.5 : -0.5,
        corner & 2 ? dimensions[1] - 0.5 : -0.5,
        corner & 4 ? dimensions[2] - 0.5 : -0.5,
      ]) as Point3
  );
}

/**
 * Returns the points where a plane crosses the edges of the box that holds
 * every voxel of the volume. Fewer than three points mean that the plane does
 * not cut the volume.
 */
function getPlaneVolumeIntersectionPoints(
  volume: SliceVolume,
  planePoint: Point3,
  planeNormal: Point3
): Point3[] {
  const corners = getVolumeBoxCorners(volume);
  const distances = corners.map((corner) =>
    vec3.dot(
      vec3.subtract(
        createVector(),
        corner as unknown as vec3,
        planePoint as unknown as vec3
      ),
      planeNormal as unknown as vec3
    )
  );
  const points: Point3[] = [];

  for (let cornerIndex = 0; cornerIndex < 8; cornerIndex++) {
    for (let axisBit = 1; axisBit <= 4; axisBit <<= 1) {
      if (cornerIndex & axisBit) {
        continue;
      }

      const otherIndex = cornerIndex | axisBit;
      const startDistance = distances[cornerIndex];
      const endDistance = distances[otherIndex];

      if (startDistance === 0) {
        points.push(corners[cornerIndex]);
      }

      if (endDistance === 0) {
        points.push(corners[otherIndex]);
      }

      if (startDistance * endDistance < 0) {
        points.push(
          vec3.lerp(
            createVector(),
            corners[cornerIndex] as unknown as vec3,
            corners[otherIndex] as unknown as vec3,
            startDistance / (startDistance - endDistance)
          ) as Point3
        );
      }
    }
  }

  return points;
}

/**
 * Geometry of the slice when the view normal follows a volume axis. The slice
 * keeps the voxel grid of the volume, so with snapToSlice its pixels are an
 * exact copy of one slice of voxels. Without snapToSlice the slice keeps the
 * same rows and columns but lies on the plane through the focal point. So does
 * the slice of a slab whose plane lies beside the volume (isBesideVolume). Each
 * row of the slice runs along the lower of the two volume axes of the plane,
 * so that a row is read from one slice image where that is possible. The rows
 * are in the order that gives the image the same handedness as an aligned
 * slice. The view may be rotated in its own plane, the slice does not follow.
 */
function getAxisSliceGeometry(
  volume: IImageVolume,
  focalPoint: Point3,
  viewPlaneNormal: Point3,
  sliceAxis: number,
  snapToSlice: boolean,
  isBesideVolume = false
): VolumeSliceGeometry | undefined {
  const { dimensions, imageData, spacing } = volume;
  const axes = getVolumeAxes(volume);
  const continuousIndex = transformWorldToIndexContinuous(
    imageData,
    focalPoint
  );
  // Labelmaps resolve a midpoint in grid order just like the picker. Keep
  // the nearest-neighbor convention for image intensities and slab samples.
  let sliceIndex =
    snapToSlice &&
    volume.reductionStatistic === VoxelStatistics.ForegroundMajority
      ? Math.round(continuousIndex[sliceAxis])
      : Math.floor(continuousIndex[sliceAxis] + 0.5 - SLICE_INDEX_EPSILON);

  if (sliceIndex < 0 || sliceIndex >= dimensions[sliceAxis]) {
    if (!isBesideVolume) {
      return;
    }

    sliceIndex = Math.min(Math.max(sliceIndex, 0), dimensions[sliceAxis] - 1);
  }

  const [xAxis, yAxis] = [0, 1, 2].filter((axis) => axis !== sliceAxis);
  const handedness = vec3.dot(
    vec3.cross(
      createVector(),
      axes[xAxis] as unknown as vec3,
      axes[yAxis] as unknown as vec3
    ),
    viewPlaneNormal as unknown as vec3
  );
  // Keep labels in increasing grid order. The display transform already
  // handles flips. Reversing the buffer would reverse the tie at exactly
  // half a voxel when Canvas samples its rows a second time.
  const rowsFollowAxis =
    volume.reductionStatistic === VoxelStatistics.ForegroundMajority ||
    handedness < 0;
  const originIndex: Point3 = [0, 0, 0];

  originIndex[sliceAxis] =
    snapToSlice && !isBesideVolume ? sliceIndex : continuousIndex[sliceAxis];
  originIndex[yAxis] = rowsFollowAxis ? 0 : dimensions[yAxis] - 1;

  return {
    origin: transformIndexToWorld(imageData, originIndex) as Point3,
    xDirection: axes[xAxis],
    yDirection: rowsFollowAxis
      ? axes[yAxis]
      : (vec3.negate(createVector(), axes[yAxis] as unknown as vec3) as Point3),
    zDirection: viewPlaneNormal,
    spacing: [spacing[xAxis], spacing[yAxis]],
    width: dimensions[xAxis],
    height: dimensions[yAxis],
    sliceIndex,
  };
}

/**
 * Returns the number of pixels that cover an extent with pixels of about the
 * given size, at least one and at most maxSize.
 */
function getPixelCount(
  extent: number,
  pixelSize: number,
  maxSize: number
): number {
  return Math.min(maxSize, Math.max(1, Math.ceil(extent / pixelSize)));
}

/**
 * Returns the direction of a row of an oblique slice: the line where the
 * view plane meets a slice of the volume along k. A view normal along k
 * itself, which is oblique only for a volume whose axes are not at right
 * angles (see getExactSliceAxis), has no such line, and its rows follow the
 * i axis of the volume, laid into the view plane.
 */
function getObliqueRowDirection(
  volume: SliceVolume,
  viewPlaneNormal: Point3
): Point3 {
  const axes = getVolumeAxes(volume);
  const normal = viewPlaneNormal as unknown as vec3;
  const row = vec3.cross(createVector(), axes[2] as unknown as vec3, normal);

  if (!(vec3.length(row) > ROW_DIRECTION_EPSILON)) {
    vec3.scaleAndAdd(
      row,
      axes[0] as unknown as vec3,
      normal,
      -vec3.dot(axes[0] as unknown as vec3, normal)
    );
  }

  return vec3.normalize(createVector(), row) as Point3;
}

/**
 * Geometry of the slice when the view plane is oblique to the volume. The
 * slice covers `points`, the corners of the part of the view plane that it
 * shows: by default the part that cuts the volume. Its pixel size is close to
 * pixelSpacing, or to the voxel size along each direction of the plane when
 * pixelSpacing is not given. Each row of the slice is the line
 * where the view plane meets one slice of the volume, so a row is read from
 * one slice image, which keeps the reads close together in memory. The rows
 * depend only on the plane, so the slice stays the same when the view turns
 * in its own plane.
 */
function getObliqueSliceGeometry(
  volume: SliceVolume,
  focalPoint: Point3,
  viewPlaneNormal: Point3,
  pixelSpacing: number | undefined,
  maxSize: number,
  points = getPlaneVolumeIntersectionPoints(volume, focalPoint, viewPlaneNormal)
): VolumeSliceGeometry | undefined {
  const { dimensions, imageData } = volume;
  const xDirection = getObliqueRowDirection(volume, viewPlaneNormal);
  const yDirection = vec3.normalize(
    createVector(),
    vec3.cross(
      createVector(),
      xDirection as unknown as vec3,
      viewPlaneNormal as unknown as vec3
    )
  ) as Point3;

  if (points.length < MINIMUM_PLANE_INTERSECTION_POINTS) {
    return;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  points.forEach((point) => {
    const offset = vec3.subtract(
      createVector(),
      point as unknown as vec3,
      focalPoint as unknown as vec3
    );
    const x = vec3.dot(offset, xDirection as unknown as vec3);
    const y = vec3.dot(offset, yDirection as unknown as vec3);

    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  });

  const extentX = maxX - minX;
  const extentY = maxY - minY;
  const width = getPixelCount(
    extentX,
    pixelSpacing ??
      getEffectiveSpacingAlongDirection(volume as IImageVolume, xDirection),
    maxSize
  );
  const height = getPixelCount(
    extentY,
    pixelSpacing ??
      getEffectiveSpacingAlongDirection(volume as IImageVolume, yDirection),
    maxSize
  );
  const spacing: Point2 = [extentX / width, extentY / height];

  if (!(spacing[0] > 0) || !(spacing[1] > 0)) {
    return;
  }

  const origin = stepAlong(
    stepAlong(focalPoint, xDirection, minX + spacing[0] / 2),
    yDirection,
    minY + spacing[1] / 2
  );
  const continuousIndex = transformWorldToIndexContinuous(
    imageData,
    focalPoint
  );

  return {
    origin,
    xDirection,
    yDirection,
    zDirection: viewPlaneNormal,
    spacing,
    width,
    height,
    sliceIndex: Math.min(
      Math.max(Math.round(continuousIndex[2]), 0),
      dimensions[2] - 1
    ),
  };
}

/**
 * Returns the geometry of the slice of a volume that lies in the view plane
 * of a camera: the world position of its first pixel, the directions of its
 * rows and columns, its pixel size and its size in pixels.
 *
 * When the view normal follows a volume axis, the slice keeps the voxel grid
 * of the volume: one pixel per voxel, whatever the rotation of the view in
 * its plane. snapToSlice (default true) puts it on the centre of the nearest
 * slice of voxels, so a nearest sample copies that slice. With snapToSlice
 * false it lies on the plane through the focal point, which a linear sample
 * between two slices of voxels needs.
 *
 * For any other view plane the slice covers the part of the plane that cuts
 * the volume. The pixel size is pixelSpacing, or by default the voxel size
 * along each direction of the plane, made a little smaller so that a whole
 * number of pixels covers the cut. Width and height are at most maxSize.
 *
 * World positions are computed in double precision.
 *
 * @returns The geometry, or undefined when the plane does not cut the volume.
 */
function getVolumeSliceGeometry(
  volume: IImageVolume,
  camera: VolumeSliceCamera,
  options: VolumeSliceGeometryOptions = {}
): VolumeSliceGeometry | undefined {
  const {
    snapToSlice = true,
    pixelSpacing,
    maxSize = DEFAULT_MAX_SLICE_SIZE,
  } = options;

  if (!camera?.focalPoint || !camera.viewPlaneNormal) {
    return;
  }

  const viewPlaneNormal = vec3.normalize(
    createVector(),
    camera.viewPlaneNormal as unknown as vec3
  ) as Point3;

  if (!(vec3.length(viewPlaneNormal as unknown as vec3) > 0)) {
    return;
  }

  const sliceAxis = getExactSliceAxis(volume, viewPlaneNormal);

  if (sliceAxis !== undefined) {
    return getAxisSliceGeometry(
      volume,
      camera.focalPoint,
      viewPlaneNormal,
      sliceAxis,
      snapToSlice
    );
  }

  return getObliqueSliceGeometry(
    volume,
    camera.focalPoint,
    viewPlaneNormal,
    pixelSpacing > 0 ? pixelSpacing : undefined,
    maxSize
  );
}

/**
 * Adds whole pixels to the sides of a slice until it covers points of its
 * plane. The pixels that it had keep their places, so they keep their samples.
 */
function extendSliceGeometry(
  geometry: VolumeSliceGeometry,
  points: Point3[]
): VolumeSliceGeometry {
  const { origin, xDirection, yDirection, spacing, width, height } = geometry;
  // The rows and the columns of a volume with gantry tilt can lie askew.
  const skew = vec3.dot(
    xDirection as unknown as vec3,
    yDirection as unknown as vec3
  );
  const straighten = 1 - skew * skew;
  let left = 0;
  let right = 0;
  let above = 0;
  let below = 0;

  for (const point of points) {
    const offset = vec3.subtract(
      createVector(),
      point as unknown as vec3,
      origin as unknown as vec3
    );
    const alongX = vec3.dot(offset, xDirection as unknown as vec3);
    const alongY = vec3.dot(offset, yDirection as unknown as vec3);
    const column = (alongX - skew * alongY) / straighten / spacing[0];
    const row = (alongY - skew * alongX) / straighten / spacing[1];

    left = Math.max(left, -0.5 - column);
    right = Math.max(right, column - (width - 0.5));
    above = Math.max(above, -0.5 - row);
    below = Math.max(below, row - (height - 0.5));
  }

  const [columnsLeft, columnsRight, rowsAbove, rowsBelow] = [
    left,
    right,
    above,
    below,
  ].map((pixels) => Math.max(0, Math.ceil(pixels - COVERED_PIXEL_PART)));

  return {
    ...geometry,
    origin: stepAlong(
      stepAlong(origin, xDirection, -columnsLeft * spacing[0]),
      yDirection,
      -rowsAbove * spacing[1]
    ),
    width: width + columnsLeft + columnsRight,
    height: height + rowsAbove + rowsBelow,
  };
}

/**
 * Returns the geometry of the slice of getVolumeSliceGeometry for a slab. It
 * covers every pixel whose ray along the view normal crosses the volume within
 * half the thickness on each side of the plane, also where the plane itself
 * lies beside the volume. A thickness of 0 gives the slice of the plane.
 *
 * @returns The geometry, or undefined when the slab does not reach the volume.
 * @internal
 */
function getVolumeSlabGeometry(
  volume: IImageVolume,
  camera: VolumeSliceCamera,
  options: VolumeSliceGeometryOptions,
  thickness: number
): VolumeSliceGeometry | undefined {
  const cut = getVolumeSliceGeometry(volume, camera, options);

  if (!(thickness > 0) || !camera?.focalPoint || !camera.viewPlaneNormal) {
    return cut;
  }

  const { focalPoint } = camera;
  const {
    snapToSlice = true,
    pixelSpacing,
    maxSize = DEFAULT_MAX_SLICE_SIZE,
  } = options;
  const viewPlaneNormal = vec3.normalize(
    createVector(),
    camera.viewPlaneNormal as unknown as vec3
  ) as Point3;
  const points = getSlabPolygon(
    getVolumeBoxCorners(volume),
    focalPoint,
    viewPlaneNormal,
    // A slab that ends on a face reaches the volume, whatever rounding says.
    thickness / 2 + SLICE_INDEX_EPSILON * Math.min(...volume.spacing)
  );

  if (
    points.length < MINIMUM_PLANE_INTERSECTION_POINTS ||
    !(vec3.length(viewPlaneNormal as unknown as vec3) > 0)
  ) {
    return cut;
  }

  const sliceAxis = getExactSliceAxis(volume, viewPlaneNormal);
  const slice =
    cut ??
    (sliceAxis === undefined
      ? undefined
      : getAxisSliceGeometry(
          volume,
          focalPoint,
          viewPlaneNormal,
          sliceAxis,
          snapToSlice,
          true
        ));

  if (slice && isRayAlongAxis(volume, viewPlaneNormal, sliceAxis)) {
    return slice;
  }

  // The pixel of a cut that is narrower than one has the size of the cut.
  const hasPixelSize =
    slice && (sliceAxis !== undefined || (slice.width > 1 && slice.height > 1));
  const extended = hasPixelSize
    ? extendSliceGeometry(slice, points)
    : undefined;

  if (extended?.width <= maxSize && extended.height <= maxSize) {
    return extended;
  }

  const covering = getObliqueSliceGeometry(
    volume,
    focalPoint,
    viewPlaneNormal,
    pixelSpacing > 0 ? pixelSpacing : undefined,
    maxSize,
    points
  );
  // A slab that only touches a corner or an edge of the volume shows nothing.
  const isTouch =
    covering &&
    [covering.xDirection, covering.yDirection].some(
      (direction, side) =>
        covering.spacing[side] * [covering.width, covering.height][side] <
        COVERED_PIXEL_PART *
          (pixelSpacing > 0
            ? pixelSpacing
            : getEffectiveSpacingAlongDirection(volume, direction))
    );

  return isTouch ? undefined : covering;
}

export {
  getVolumeSliceGeometry as default,
  getVolumeSliceGeometry,
  getVolumeSlabGeometry,
  getExactSliceAxis,
  isRayAlongAxis,
};
export type {
  VolumeSliceCamera,
  VolumeSliceGeometry,
  VolumeSliceGeometryOptions,
};

/**
 * @internal Shared by the planar reslicer and oblique labelmaps. A screen
 * pixel is sampled at its centre. Project roundoff back onto the view plane.
 */
export function screenSliceGeometry(
  camera: VolumeSliceCamera,
  width: number,
  height: number,
  toWorld: (column: number, row: number) => Point3
): VolumeSliceGeometry | undefined {
  const normal = vec3.normalize(
    createVector(),
    camera.viewPlaneNormal as unknown as vec3
  );
  const firstPixel = toWorld(0, 0) as unknown as vec3;
  const origin = vec3.subtract(
    createVector(),
    firstPixel,
    getNormalPart(
      vec3.subtract(
        createVector(),
        firstPixel,
        camera.focalPoint as unknown as vec3
      ),
      normal
    )
  );
  const xStep = getStepInPlane(firstPixel, toWorld(width, 0), width, normal);
  const yStep = getStepInPlane(firstPixel, toWorld(0, height), height, normal);
  const spacing: Point2 = [vec3.length(xStep), vec3.length(yStep)];

  if (!(spacing[0] > 0) || !(spacing[1] > 0)) {
    return;
  }

  return {
    origin: toPoint3(origin),
    xDirection: toPoint3(vec3.scale(xStep, xStep, 1 / spacing[0])),
    yDirection: toPoint3(vec3.scale(yStep, yStep, 1 / spacing[1])),
    zDirection: toPoint3(normal),
    spacing,
    width,
    height,
    sliceIndex: 0,
  };
}

/** The part of a vector along a unit normal. */
function getNormalPart(vector: vec3, normal: vec3): vec3 {
  return vec3.scale(createVector(), normal, vec3.dot(vector, normal));
}

/**
 * The world step of one sample from `start` towards `end`, which lies `count`
 * samples away, without its part along the normal. The canvas to world
 * function builds its world points from single precision directions, which
 * puts them up to a few micrometres off the view plane; the screen grid lies
 * exactly in the plane, as the slice of the plane does.
 */
function getStepInPlane(
  start: vec3,
  end: Point3,
  count: number,
  normal: vec3
): vec3 {
  const step = vec3.scale(
    createVector(),
    vec3.subtract(createVector(), end as unknown as vec3, start),
    1 / count
  );

  return vec3.subtract(step, step, getNormalPart(step, normal));
}

function toPoint3(vector: vec3): Point3 {
  return [vector[0], vector[1], vector[2]];
}
