import { cache, utilities, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import type {
  CircleROIStartEndThresholdAnnotation,
  RectangleROIStartEndThresholdAnnotation,
} from '../../types/ToolSpecificAnnotationTypes';
import getStartEndProjectionPoints from './getStartEndProjectionPoints';

export type Boundary = number | Types.Point3 | Float32Array | Float64Array;

// The threshold tools store an axis coordinate. Always choose the dominant
// component of the ROI's original normal, including for reversed normals.
export function sliceAxis(normal: Types.Point3) {
  const axes = Array.from(normal, Math.abs);
  return axes.indexOf(Math.max(...axes));
}

/**
 * The voxel axis of a volume that lies closest to a view normal. It differs
 * from the patient axis of `sliceAxis` when the series is not axial: the slices
 * of a coronal series are stacked along voxel axis 2 and patient axis 1.
 */
export function voxelSliceAxis(
  direction: ArrayLike<number>,
  normal: ArrayLike<number>
) {
  return sliceAxis(
    [0, 1, 2].map((axis) =>
      [0, 1, 2].reduce((dot, i) => dot + direction[axis * 3 + i] * normal[i], 0)
    ) as Types.Point3
  );
}

export function sliceCoordinate(value: Boundary, normal: Types.Point3): number {
  return typeof value === 'number' ? value : value?.[sliceAxis(normal)];
}

/** How much a move changes the coordinate on the slice axis without leaving the
 * slice. It is 0 unless the slice is tilted against the patient axes. */
function driftInSlice(from: Boundary, to: Boundary, normal: Types.Point3) {
  const axis = sliceAxis(normal);
  const depth = [0, 1, 2].reduce(
    (d, i) => d + (to[i] - from[i]) * normal[i],
    0
  );
  return to[axis] - from[axis] - depth * normal[axis];
}

/** The range of an ROI is measured on the line through its first handle, along
 * the normal. Each projection has a point of that line, also in a drag. */
const rangeAnchor = ({ data }: Annotation): Types.Point3 =>
  (data.cachedStats?.projectionPoints as Types.Point3[][])?.[0]?.[0] ??
  data.handles.points[0];

/** The coordinate in the range of an ROI of the slice through a world point.
 * On a tilted series the points of one slice differ on the slice axis. */
export function rangeCoordinate(record: Annotation, value: Boundary): number {
  const normal = record.metadata.viewPlaneNormal;
  const coordinate = sliceCoordinate(value, normal);
  return typeof value === 'number' || !value
    ? coordinate
    : coordinate - driftInSlice(rangeAnchor(record), value, normal);
}

/** Move the handles along the normal to their slice: the corners of a rectangle
 * to the start, the centre of a circle to the middle. Each keeps its place in
 * the slice, also on a tilted series. */
export function placeRangeHandles(
  record: Annotation,
  start: number,
  end: number
) {
  const { viewPlaneNormal, toolName } = record.metadata;
  const { points } = record.data.handles;
  const circle = toolName === 'CircleROIStartEndThreshold';
  const moving = circle ? [points[0]] : points;
  const coordinate = circle
    ? utilities.roundToPrecision((start + end) / 2)
    : start;
  const [placed] = getStartEndProjectionPoints(
    moving,
    sliceAxis(viewPlaneNormal),
    coordinate,
    coordinate,
    1,
    viewPlaneNormal
  );
  moving.forEach((point, i) => Object.assign(point, placed[i]));
}

type ThresholdROI =
  | RectangleROIStartEndThresholdAnnotation
  | CircleROIStartEndThresholdAnnotation;

export function isThresholdRange(record: Annotation): record is ThresholdROI {
  return (
    record.metadata?.toolName === 'CircleROIStartEndThreshold' ||
    record.metadata?.toolName === 'RectangleROIStartEndThreshold'
  );
}

/** An export can follow the edit or an undo before any pane has rendered.
 * Keep the planes and image references together. Only statistics can wait. */
export function updateThresholdProjections(
  record: ThresholdROI,
  volume?: Types.IImageVolume
) {
  const { data, metadata } = record;
  const { viewPlaneNormal, spacingInNormal, volumeId, dimensionGroupNumber } =
    metadata;
  const stats = data.cachedStats;
  if (
    !stats ||
    !data.handles?.points?.length ||
    !(spacingInNormal > 0) ||
    !viewPlaneNormal
  )
    return;
  const axis = sliceAxis(viewPlaneNormal);
  const projections = getStartEndProjectionPoints(
    data.handles.points,
    axis,
    sliceCoordinate(data.startCoordinate, viewPlaneNormal),
    sliceCoordinate(data.endCoordinate, viewPlaneNormal),
    spacingInNormal,
    viewPlaneNormal
  );

  // History has no initiating viewport. A different pane may show another phase.
  const source = volume ?? (volumeId && cache.getVolume(volumeId));
  if (source) {
    const { direction, spacing } = source;
    const imageIds =
      !volume && dimensionGroupNumber && source.isDynamicVolume?.()
        ? (source as Types.IDynamicImageVolume).getDimensionGroupImageIds(
            dimensionGroupNumber
          )
        : source.imageIds;
    stats.projectionPointsImageIds = projections.map((points) =>
      utilities.getClosestImageId(
        { direction, spacing, imageIds },
        points[0],
        viewPlaneNormal
      )
    );
  } else {
    // With the source unloaded, retain only references to unchanged planes.
    const known = new Map(
      (stats.projectionPoints as Types.Point3[][])?.map((points, i) => [
        points[0]?.[axis],
        stats.projectionPointsImageIds?.[i],
      ])
    );
    stats.projectionPointsImageIds = projections.map((points) =>
      known.get(points[0][axis])
    );
  }
  stats.projectionPoints = projections;
}

/** A drag moves the handles within their slice, and the range has to stay on
 * the same slices. On a tilted series that takes other coordinates. */
export function followThresholdHandles(
  record: ThresholdROI,
  volume?: Types.IImageVolume
) {
  const { data, metadata } = record;
  const [first] = data.handles?.points ?? [];
  if (first && metadata.viewPlaneNormal) {
    const drift = driftInSlice(
      rangeAnchor(record),
      first,
      metadata.viewPlaneNormal
    );
    // A stored normal of single precision gives a drift of this size at rest.
    if (Math.abs(drift) > 1e-4) {
      const [start, end] = [data.startCoordinate, data.endCoordinate].map(
        (value) => rangeCoordinate(record, value) + drift
      );
      data.startCoordinate = start;
      data.endCoordinate = end;
    }
  }
  updateThresholdProjections(record, volume);
}
