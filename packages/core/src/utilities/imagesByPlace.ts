import { vec3 } from 'gl-matrix';
import { MetadataModules } from '../enums';
import {
  holdsImagesNearTheirPlace,
  inPlaneTolerance,
  SLICE_SPACING_TOLERANCE,
} from '../internal/sliceGrid';
import * as metaData from '../metaData';
import type { Point3 } from '../types';
import { getImageFrame, hasUnusableFrame } from './imageFrame';
import splitImageIdsBy4DTags from './splitImageIdsBy4DTags';

/** @internal For the masks of the tools, which are placed as their layer is. */
export { holdsImagesNearTheirPlace };

type ShownTimePoint = {
  /** The time point of a 4D series, from 1. */
  dimensionGroupNumber?: number;
};

/** The plane of a view. */
export type ViewedPlane = {
  focalPoint?: Point3;
  viewPlaneNormal?: Point3;
};

/** Where one image was acquired. */
type PlacedImage = {
  imageIdIndex: number;
  center: vec3;
  normal: vec3;
  /** Half the diagonal of the image, in mm. */
  halfDiagonal: number;
  /** The slice thickness of the metadata, in mm, or 0. */
  thickness: number;
  /** How far from its plane the image shows, in mm. */
  reach: number;
  /** The rounding of a position that counts for nothing, in mm. */
  tolerance: number;
};

/** What a layer shows of one of its images on the plane of the source. */
export type ImagePlace =
  /** Its image, which lies `planeOffset` mm along the view from the source. */
  | { state: 'shown'; planeOffset: number }
  /** Nothing: the image was not acquired there. */
  | { state: 'elsewhere' }
  /** Nothing, on no slice: its images lie across the plane of the source. */
  | { state: 'otherPlane' };

const PARALLEL_EPSILON = 1e-3;

/** The cosine of a turn that still means the plane of an image, not a cut across. */
const NEARLY_PARALLEL = 0.5;

/**
 * @internal The images of a layer that is drawn from its images over the source,
 * or the images of a mask over another series, by the place where they were
 * acquired. On each plane of the source it shows the
 * image that lies there, within half a slice, and in a gap of the series
 * nothing. It is for layers whose images form no regular volume, so no step
 * between slices is assumed: half a slice is half the distance to the nearer
 * neighbour of the image, and never more than half the usual distance of the
 * series, or half the slice thickness where that is larger. Between two images
 * whose distance is almost the usual one there is no gap: they meet halfway.
 *
 * Images whose metadata does not say where they lie yet, as of files that are
 * not loaded, are taken by their index in the source, as a stack. Once such an
 * image is loaded, it shows only when it lies on the plane of the source.
 */
export class ImagesByPlace {
  /** What the metadata said of each image, by index. */
  private readonly images: PlacedImage[] = [];
  /** The images of each time point, once the place of all is known. */
  private groups?: PlacedImage[][];

  constructor(private readonly imageIds: string[]) {}

  /**
   * The index of the image to show on a plane: undefined when none was
   * acquired there, and `fallbackImageIdIndex` when the places are not known.
   */
  getImageIdIndex(
    plane: ViewedPlane | undefined,
    viewState: ShownTimePoint | undefined,
    fallbackImageIdIndex: number
  ): number | undefined {
    const images = this.getImages(viewState);

    if (!images || !plane?.focalPoint || !plane.viewPlaneNormal) {
      return fallbackImageIdIndex;
    }

    return getNearestImage(images, plane, true)?.imageIdIndex;
  }

  /**
   * The index of the image nearest to a plane, however far it is. Undefined for
   * a plane that lies across the images.
   */
  getNearestImageIdIndex(
    plane: ViewedPlane | undefined,
    viewState: ShownTimePoint | undefined
  ): number | undefined {
    if (!plane?.focalPoint || !plane.viewPlaneNormal) {
      return;
    }

    const images = this.getImages(viewState)?.filter((image) =>
      isParallel(image, plane)
    );

    return images && getNearestImage(images, plane)?.imageIdIndex;
  }

  /** What the layer shows on a plane while it holds an image. */
  getPlaceOfImage(
    imageIdIndex: number,
    plane: ViewedPlane | undefined,
    viewState: ShownTimePoint | undefined
  ): ImagePlace {
    const images = this.getImages(viewState);
    const image = this.readImage(imageIdIndex);

    if (!image || !plane?.focalPoint || !plane.viewPlaneNormal) {
      return { state: 'shown', planeOffset: 0 };
    }

    // An image of another time point is not the one that the view asks for.
    const isAskedFor =
      !images || this.groups.length === 1 || images.includes(image);
    const place: ImagePlace = isAskedFor
      ? getPlace(image, plane)
      : { state: 'elsewhere' };

    return place.state === 'elsewhere' &&
      images &&
      !this.showsPlane(images, plane)
      ? { state: 'otherPlane' }
      : place;
  }

  /**
   * Whether a slab around a plane holds an image that is not the one shown, by
   * the places of the images: a layer that is drawn from its images shows one.
   *
   * @param depth - The full thickness of the slab, in mm
   */
  hasMoreImagesInDepth(
    shownImageIdIndex: number | undefined,
    plane: ViewedPlane | undefined,
    depth: number,
    viewState: ShownTimePoint | undefined
  ): boolean {
    return (
      depth > 0 &&
      !!plane?.focalPoint &&
      !!plane.viewPlaneNormal &&
      !!this.getImages(viewState)?.some(
        (image) =>
          image.imageIdIndex !== shownImageIdIndex &&
          isParallel(image, plane) &&
          Math.abs(getDistance(image, plane)) <= depth / 2 + image.tolerance
      )
    );
  }

  /**
   * Whether the images can show a plane: not when all of them lie across it, and
   * not when one that lies there is turned too far to show whole. Images with
   * other neighbours can show at another turn.
   */
  private showsPlane(images: PlacedImage[], plane: ViewedPlane): boolean {
    return (
      images.some((image) => isParallel(image, plane)) &&
      (!!getNearestImage(images, plane, true) ||
        !images.some(
          (image) =>
            isInReach(image, getDistance(image, plane)) &&
            getCosine(image, plane) > NEARLY_PARALLEL
        ))
    );
  }

  /**
   * The images of the time point of the viewport, the first when it names none,
   * or undefined while an image does not say where it lies.
   */
  private getImages(
    viewState: ShownTimePoint | undefined
  ): PlacedImage[] | undefined {
    if (!this.groups) {
      // From the last one back, as files are read from the first one on.
      for (let index = this.imageIds.length - 1; index >= 0; index--) {
        if (!this.readImage(index)) {
          return;
        }
      }

      this.groups = groupByTimePoint(this.imageIds, this.images);
    }

    return (
      this.groups[(viewState?.dimensionGroupNumber ?? 1) - 1] ?? this.groups[0]
    );
  }

  private readImage(imageIdIndex: number): PlacedImage | undefined {
    return (this.images[imageIdIndex] ??= readImage(
      this.imageIds[imageIdIndex],
      imageIdIndex
    ));
  }
}

/** @internal The plane of an image by its metadata, or undefined when it does not say. */
export function getPlaneOfImage(
  imageId: string | undefined
): ViewedPlane | undefined {
  const image = imageId ? readImage(imageId, 0) : undefined;

  return (
    image && {
      focalPoint: [...image.center] as Point3,
      viewPlaneNormal: [...image.normal] as Point3,
    }
  );
}

function readImage(
  imageId: string,
  imageIdIndex: number
): PlacedImage | undefined {
  const plane = metaData.get(MetadataModules.IMAGE_PLANE, imageId);

  if (
    plane?.imagePositionPatient?.length !== 3 ||
    !plane.imageOrientationPatient ||
    plane.usingDefaultValues ||
    hasUnusableFrame(plane)
  ) {
    return;
  }

  const { rowCosines, columnCosines } = getImageFrame(plane);
  const { rows = 1, columns = 1, pixelSpacing } = plane;
  const width = (columns - 1) * (pixelSpacing?.[1] || 1);
  const height = (rows - 1) * (pixelSpacing?.[0] || 1);
  const center = [...plane.imagePositionPatient] as unknown as vec3;

  vec3.scaleAndAdd(center, center, rowCosines, width / 2);
  vec3.scaleAndAdd(center, center, columnCosines, height / 2);

  const normal = [0, 0, 0] as unknown as vec3;

  vec3.cross(normal, rowCosines, columnCosines);
  const thickness = plane.sliceThickness > 0 ? plane.sliceThickness : 0;

  return {
    imageIdIndex,
    center,
    normal: vec3.normalize(normal, normal),
    halfDiagonal: Math.hypot(width, height) / 2,
    thickness,
    reach: thickness / 2,
    tolerance: inPlaneTolerance(pixelSpacing),
  };
}

/** The images of each time point, each with how far it shows. */
function groupByTimePoint(
  imageIds: string[],
  images: PlacedImage[]
): PlacedImage[][] {
  // Only the time points of a 4D series put images at one place.
  if (!setReach(images)) {
    return [images];
  }

  const { imageIdGroups } = splitImageIdsBy4DTags(imageIds);

  if (imageIdGroups.length < 2) {
    return [images];
  }

  const imageOf = new Map(images.map((image, i) => [imageIds[i], image]));
  const groups = imageIdGroups.map((group) =>
    group.map((imageId) => imageOf.get(imageId)).filter(Boolean)
  );

  groups.forEach(setReach);

  return groups;
}

/**
 * Sets how far each image of a time point shows, see `ImagesByPlace`, and
 * gives whether several images lie at one place.
 */
function setReach(images: PlacedImage[]): boolean {
  let sharesPlace = false;
  const stacks: PlacedImage[][] = [];

  for (const image of images) {
    const stack = stacks.find(
      ([{ normal }]) => vec3.dot(normal, image.normal) > 1 - PARALLEL_EPSILON
    );

    if (stack) {
      stack.push(image);
    } else {
      stacks.push([image]);
    }
  }

  for (const stack of stacks) {
    const { normal, tolerance } = stack[0];
    const slices = stack
      .map((image) => ({ image, depth: vec3.dot(normal, image.center) }))
      .sort((a, b) => a.depth - b.depth);
    const gaps = slices
      .slice(1)
      .map(({ depth }, index) => depth - slices[index].depth);
    const steps = gaps.filter((gap) => gap > tolerance).sort((a, b) => a - b);

    sharesPlace ||= steps.length < gaps.length;

    if (!steps.length) {
      continue;
    }

    const usual = steps[Math.floor((steps.length - 1) / 2)];
    // The steps of a regular grid are each almost the mean step. Of any other
    // series, a step that is almost the usual one is no gap either.
    const mean = steps.reduce((sum, step) => sum + step, 0) / steps.length;
    const isRegular = steps.every(
      (step) => Math.abs(step - mean) <= SLICE_SPACING_TOLERANCE * mean
    );
    const widest = isRegular
      ? steps[steps.length - 1]
      : (1 + SLICE_SPACING_TOLERANCE) * usual;

    // The images at one position have the same neighbours.
    for (let start = 0; start < slices.length; ) {
      let end = start;

      while (end < gaps.length && gaps[end] <= tolerance) {
        end++;
      }

      const around = [gaps[start - 1], gaps[end]].filter(
        (gap) => gap !== undefined
      );
      const nearer = Math.min(...around);
      const joined = Math.max(0, ...around.filter((gap) => gap <= widest));

      for (; start <= end; start++) {
        const { image } = slices[start];

        image.reach =
          Math.max(joined, Math.min(nearer, Math.max(usual, image.thickness))) /
          2;
      }
    }
  }

  return sharesPlace;
}

/** How far along the view an image lies from the plane of the source. */
function getDistance(
  { center }: PlacedImage,
  { focalPoint, viewPlaneNormal }: ViewedPlane
): number {
  return (
    (center[0] - focalPoint[0]) * viewPlaneNormal[0] +
    (center[1] - focalPoint[1]) * viewPlaneNormal[1] +
    (center[2] - focalPoint[2]) * viewPlaneNormal[2]
  );
}

/**
 * Whether an image shows the plane of the source: its tilt moves it by less
 * than half a slice across the image, as `isAcquisitionPlaneNormal` says it of
 * a volume.
 */
function isParallel(image: PlacedImage, plane: ViewedPlane): boolean {
  const cosine = getCosine(image, plane);

  return (
    cosine > NEARLY_PARALLEL &&
    Math.sqrt(1 - cosine * cosine) * image.halfDiagonal <
      Math.max(image.reach, image.tolerance)
  );
}

function getCosine(image: PlacedImage, plane: ViewedPlane): number {
  return Math.min(1, Math.abs(vec3.dot(image.normal, plane.viewPlaneNormal)));
}

function isInReach(image: PlacedImage, distance: number): boolean {
  return Math.abs(distance) <= image.reach + image.tolerance;
}

function getPlace(image: PlacedImage, plane: ViewedPlane): ImagePlace {
  const distance = getDistance(image, plane);

  return isInReach(image, distance) && isParallel(image, plane)
    ? { state: 'shown', planeOffset: -distance }
    : { state: 'elsewhere' };
}

/**
 * The image nearest to a plane, with `shownOnly` among those that show on it.
 * Of two at the same distance it is the one further along the view plane
 * normal, as for a point halfway between two images of a stack, and of several
 * at one position the first.
 */
function getNearestImage(
  images: PlacedImage[],
  plane: ViewedPlane,
  shownOnly = false
): PlacedImage | undefined {
  let nearest: PlacedImage | undefined;
  let nearestDistance = Infinity;

  for (const image of images) {
    const distance = getDistance(image, plane);
    const closer = Math.abs(nearestDistance) - Math.abs(distance);

    if (
      (closer > image.tolerance ||
        (closer > -image.tolerance &&
          distance > nearestDistance + image.tolerance)) &&
      (!shownOnly || (isInReach(image, distance) && isParallel(image, plane)))
    ) {
      nearest = image;
      nearestDistance = distance;
    }
  }

  return nearest;
}
