import { imagePlaneNormal } from '@cornerstonejs/core/utilities/getImageDataMetadata';
import { isEarlierImagesFrameOfReferenceUID } from '@cornerstonejs/core/utilities/getImagesFrameOfReferenceUID';
import {
  getSliceBandDepth,
  isDepthInSliceBand,
  isDepthRangeInSliceBand,
  type SliceBand,
} from '@cornerstonejs/core/utilities/sliceBand';
import { vec3 } from 'gl-matrix';
import { CONSTANTS, metaData, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { isAnyOrientationTool } from '../../internal/anyOrientation';
import type { Annotations, Annotation } from '../../types';

const { EPSILON } = CONSTANTS;

/** The cosine of the angle between two normals of parallel planes, at least. */
const PARALLEL_THRESHOLD = 1 - EPSILON;

/**
 * Filters the visible annotations to those on the slice that a camera shows,
 * by the rule of `isAnnotationOnSlice`, for slices `spacingInNormalDirection`
 * apart: the slice reaches half that spacing on each side of the plane of
 * the focal point. An annotation that no point places is kept when its
 * plane is parallel to the slice, or when it names only a frame of
 * reference.
 *
 * @param annotations - Annotations
 * @param camera - The camera
 * @param spacingInNormalDirection - The distance between two slices along the
 * view plane normal
 * @returns The annotations on the slice.
 */
export default function filterAnnotationsWithinSlice(
  annotations: Annotations,
  camera: Types.ICamera,
  spacingInNormalDirection: number
): Annotations {
  const normal = toUnitVector(camera.viewPlaneNormal);

  if (!normal || !camera.focalPoint) {
    return [];
  }

  const band: SliceBand = {
    point: camera.focalPoint,
    normal,
    below: spacingInNormalDirection / 2,
    above: spacingInNormalDirection / 2,
  };

  return annotations.filter((annotation) => {
    if (annotation.isVisible === false) {
      return false;
    }

    if (isPlacedByPoints(annotation)) {
      return isAnnotationOnSlice(annotation, band);
    }

    const planeNormal = getAnnotationPlaneNormal(annotation);
    const { referencedImageId, FrameOfReferenceUID } =
      annotation.metadata ?? {};

    return planeNormal
      ? isParallel(planeNormal, normal)
      : !referencedImageId && Boolean(FrameOfReferenceUID);
  });
}

/**
 * The points of the data of an annotation: its handles, or the polyline of
 * its contour when it has no handles.
 */
function getAnnotationPoints(annotation: Annotation): Types.Point3[] {
  const { data } = annotation;

  return data?.handles?.points?.length
    ? data.handles.points
    : (data?.contour?.polyline ?? []);
}

/**
 * Whether an annotation shows in any orientation of the view: one point of a
 * Probe, a drag probe or another tool built on the Probe, whose registered
 * tool class says so. That point has no plane of its own, so it is on every
 * slice that passes through it. Any other annotation of one point is placed
 * as a shape is: in its own plane, when it has one.
 */
export function showsInAnyOrientation(annotation: Annotation): boolean {
  return (
    getAnnotationPoints(annotation).length === 1 &&
    isAnyOrientationTool(annotation.metadata?.toolName)
  );
}

/**
 * Whether points place an annotation in the world: those of its data, or
 * else the point of its plane restriction. Another annotation, as a key
 * image without a point, is placed only by what its reference names.
 */
export function isPlacedByPoints(annotation: Annotation): boolean {
  return (
    getAnnotationPoints(annotation).length > 0 ||
    Boolean(annotation.metadata?.planeRestriction?.point)
  );
}

/**
 * Whether an annotation that points place (`isPlacedByPoints`) is on the
 * slice of a slice band, the same test whatever draws the slice, as in 3D
 * Slicer. Only a geometry in the frame of reference of the slice, with
 * finite numbers, can be on it. The points are those of its data, else the
 * point of its plane restriction.
 *
 * - A Probe, a drag probe or another tool built on the Probe, with data of
 *   one point (`showsInAnyOrientation`): the point lies within the band, in
 *   any orientation of the view.
 * - A shape with a plane, the view plane normal that it stores, else the
 *   normal of its plane restriction, else the normal of its image: the plane
 *   is parallel to the slice, and the depths of its points along the normal
 *   of the slice span a range that touches the band, so a shape that tilts
 *   through several slices shows on each of them.
 * - Points without a plane: every point lies within the band.
 *
 * @param annotation - An annotation that points place.
 * @param band - The slice band.
 * @param imageIds - The images of the viewport, which take a reference saved
 * with the frame of reference made up for them before it took a SHA-256
 * digest.
 * @returns Whether the annotation is on the slice.
 */
export function isAnnotationOnSlice(
  annotation: Annotation,
  band: SliceBand,
  imageIds?: string[]
): boolean {
  const metadata = annotation.metadata ?? ({} as Annotation['metadata']);
  const dataPoints = getAnnotationPoints(annotation);
  const points = dataPoints.length
    ? dataPoints
    : metadata.planeRestriction?.point
      ? [metadata.planeRestriction.point]
      : [];

  if (
    !points.length ||
    hasNonFiniteGeometry(metadata) ||
    !points.every(isFinitePoint) ||
    !isInFrameOfReference(metadata, band, imageIds)
  ) {
    return false;
  }

  if (showsInAnyOrientation(annotation)) {
    return isDepthInSliceBand(band, getSliceBandDepth(band, points[0]));
  }

  const planeNormal = getAnnotationPlaneNormal(annotation);

  if (!planeNormal) {
    return points.every((point) =>
      isDepthInSliceBand(band, getSliceBandDepth(band, point))
    );
  }

  if (!isParallel(planeNormal, band.normal)) {
    return false;
  }

  let min = Infinity;
  let max = -Infinity;

  for (const point of points) {
    const depth = getSliceBandDepth(band, point);

    if (isDepthInSliceBand(band, depth)) {
      return true;
    }

    min = Math.min(min, depth);
    max = Math.max(max, depth);
  }

  return isDepthRangeInSliceBand(band, min, max);
}

/**
 * The normal of the plane of an annotation, of unit length: the view plane
 * normal that it stores, else the normal of its plane restriction, else the
 * normal of the image that it names. Undefined for an annotation placed by
 * its points alone.
 */
function getAnnotationPlaneNormal(
  annotation: Annotation
): Types.Point3 | undefined {
  const { viewPlaneNormal, planeRestriction, referencedImageId } =
    annotation.metadata ?? {};
  const { inPlaneVector1, inPlaneVector2 } = planeRestriction ?? {};

  return (
    toUnitVector(viewPlaneNormal) ??
    toUnitVector(
      inPlaneVector1 && inPlaneVector2
        ? vec3.cross(
            vec3.create(),
            inPlaneVector1 as unknown as vec3,
            inPlaneVector2 as unknown as vec3
          )
        : undefined
    ) ??
    (referencedImageId
      ? imagePlaneNormal(metaData.get('imagePlaneModule', referencedImageId))
      : undefined)
  );
}

/**
 * Whether two unit normals are those of parallel planes, the same or
 * opposite: a view can look at the same slice from either side.
 */
function isParallel(normal: Types.Point3, other: Types.Point3): boolean {
  return (
    Math.abs(vec3.dot(normal as unknown as vec3, other as unknown as vec3)) >=
    PARALLEL_THRESHOLD
  );
}

/**
 * Whether an annotation is in the frame of reference of the slice: each
 * frame of reference that it names, else that of the image that it names,
 * is the frame of the slice, or the one made up for the images of the
 * viewport before it took a SHA-256 digest when it names one of those
 * images, as a reference saved then. An annotation that names none is in it.
 */
function isInFrameOfReference(
  metadata: Annotation['metadata'],
  band: SliceBand,
  imageIds?: string[]
): boolean {
  const { FrameOfReferenceUID: frameOfSlice } = band;

  if (!frameOfSlice) {
    return true;
  }

  const frames = [
    metadata.FrameOfReferenceUID ??
      (metadata.referencedImageId
        ? metaData.get('imagePlaneModule', metadata.referencedImageId)
            ?.frameOfReferenceUID
        : undefined),
    metadata.planeRestriction?.FrameOfReferenceUID,
  ].filter(Boolean);

  return frames.every(
    (frame) =>
      frame === frameOfSlice ||
      isEarlierFrameOfImages(frame, metadata, imageIds)
  );
}

function isEarlierFrameOfImages(
  frame: string,
  metadata: Annotation['metadata'],
  imageIds?: string[]
): boolean {
  const imageURI =
    metadata.referencedImageURI ??
    (metadata.referencedImageId
      ? utilities.imageIdToURI(metadata.referencedImageId)
      : undefined);

  return Boolean(
    imageURI &&
      imageIds?.length &&
      isEarlierImagesFrameOfReferenceUID(frame, imageIds) &&
      imageIds.some((imageId) => utilities.imageIdToURI(imageId) === imageURI)
  );
}

/**
 * Whether the geometry of the metadata of an annotation has a number that
 * is not finite, as the focal point of NaN that the centre of an empty
 * segment gives.
 */
function hasNonFiniteGeometry(metadata: Annotation['metadata']): boolean {
  const { planeRestriction } = metadata;

  return (
    [
      metadata.cameraFocalPoint,
      metadata.viewPlaneNormal,
      metadata.viewUp,
      planeRestriction?.point,
      planeRestriction?.inPlaneVector1,
      planeRestriction?.inPlaneVector2,
    ].some((vector) => vector && !isFinitePoint(vector)) ||
    (metadata.sliceIndex !== undefined && !Number.isFinite(metadata.sliceIndex))
  );
}

function isFinitePoint(point: ArrayLike<number>): boolean {
  return Array.from(point).every(Number.isFinite);
}

/** A vector scaled to unit length, or undefined without a direction. */
function toUnitVector(
  vector: ArrayLike<number> | undefined
): Types.Point3 | undefined {
  if (!vector || vector.length < 3 || !isFinitePoint(vector)) {
    return;
  }

  const length = Math.hypot(vector[0], vector[1], vector[2]);

  return length > 0
    ? [vector[0] / length, vector[1] / length, vector[2] / length]
    : undefined;
}
