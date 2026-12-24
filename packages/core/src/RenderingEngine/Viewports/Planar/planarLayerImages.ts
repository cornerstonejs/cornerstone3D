import { vec3 } from 'gl-matrix';
import { MetadataModules, OrientationAxis } from '../../../enums';
import { inPlaneTolerance } from '../../../internal/sliceGrid';
import * as metaData from '../../../metaData';
import type { FidelityIssue, Point3 } from '../../../types';
import { getImageFrame, hasUnusableFrame } from '../../../utilities/imageFrame';
import splitImageIdsBy4DTags from '../../../utilities/splitImageIdsBy4DTags';
import type { RenderingFidelity } from '../ViewportArchitectureTypes';
import type { PlanarPayload, PlanarViewState } from './PlanarViewportTypes';

/** The plane that the source shows. */
export type PlanarSourcePlane = {
  focalPoint?: Point3;
  viewPlaneNormal?: Point3;
};

/** Where one image of a layer was acquired. */
type LayerImage = {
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

/** What a layer shows on the plane of the source. */
export type PlanarLayerPlace =
  /** Its image, which lies `planeOffset` mm along the view from the source. */
  | { state: 'shown'; planeOffset: number }
  /** Nothing: the image was not acquired there. */
  | { state: 'elsewhere' }
  /** Nothing, on no slice: its images lie across the plane of the source. */
  | { state: 'otherPlane' };

type PlanarLayerRendering = Pick<
  RenderingFidelity,
  'excludeFromFidelity' | 'fidelityIssues'
> & {
  currentImageIdIndex: number;
  appearance?: { visible?: boolean };
};

const PARALLEL_EPSILON = 1e-3;

/**
 * The images of a layer that is drawn from its images over the source, by the
 * place where they were acquired. On each plane of the source it shows the
 * image that lies there, within half a slice, and in a gap of the series
 * nothing. It is for layers whose images form no regular volume, so no step
 * between slices is assumed: half a slice is half the distance to the nearer
 * neighbour of the image, and never more than half the usual distance of the
 * series, or half the slice thickness where that is larger.
 *
 * Images whose metadata does not say where they lie yet, as of files that are
 * not loaded, are taken by their index in the source, as a stack. Once such an
 * image is loaded, it shows only when it lies on the plane of the source.
 */
export class PlanarLayerImages {
  /** What the metadata said of each image, by index. */
  private readonly images: LayerImage[] = [];
  /** The images of each time point, once the place of all is known. */
  private groups?: LayerImage[][];

  constructor(private readonly imageIds: string[]) {}

  /**
   * The index of the image to show on a plane: undefined when none was
   * acquired there, and `fallbackImageIdIndex` when the places are not known.
   */
  getImageIdIndex(
    plane: PlanarSourcePlane | undefined,
    viewState: PlanarViewState | undefined,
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
    plane: PlanarSourcePlane | undefined,
    viewState: PlanarViewState | undefined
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
    plane: PlanarSourcePlane | undefined,
    viewState: PlanarViewState | undefined
  ): PlanarLayerPlace {
    const images = this.getImages(viewState);
    const image = this.readImage(imageIdIndex);

    if (!image || !plane?.focalPoint || !plane.viewPlaneNormal) {
      return { state: 'shown', planeOffset: 0 };
    }

    if (images?.every((candidate) => !isParallel(candidate, plane))) {
      return { state: 'otherPlane' };
    }

    // An image of another time point is not the one that the view asks for.
    return !images || this.groups.length === 1 || images.includes(image)
      ? getPlace(image, plane)
      : { state: 'elsewhere' };
  }

  /**
   * The images of the time point of the viewport, the first when it names none,
   * or undefined while an image does not say where it lies.
   */
  private getImages(
    viewState: PlanarViewState | undefined
  ): LayerImage[] | undefined {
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

  private readImage(imageIdIndex: number): LayerImage | undefined {
    return (this.images[imageIdIndex] ??= readImage(
      this.imageIds[imageIdIndex],
      imageIdIndex
    ));
  }
}

/**
 * The images of a display set that is mounted on its images, for the time that
 * it is a layer. Undefined for one image, as a tool adds it for the slice on
 * display: it shows whatever the source shows. Undefined too for the acquired
 * frames of a volume, which the path of that volume chooses.
 */
export function createLayerImages({
  imageIds,
  imageData,
  imageVolume,
  useWorldCoordinateImageData,
}: Pick<
  PlanarPayload,
  'imageIds' | 'imageData' | 'imageVolume' | 'useWorldCoordinateImageData'
>): PlanarLayerImages | undefined {
  return imageIds.length > 1 &&
    !imageData &&
    !imageVolume &&
    !useWorldCoordinateImageData
    ? new PlanarLayerImages(imageIds)
    : undefined;
}

/**
 * Sets on the rendering of a layer whether it draws its image on the plane of
 * the source. A layer that cannot show the plane at all is a display issue, which
 * the fidelity of the viewport tells (FIDELITY-STATE-13).
 *
 * @param imageIssues - The fidelity issues of the image itself
 */
export function placeLayerImage(
  layerImages: PlanarLayerImages,
  rendering: PlanarLayerRendering,
  plane: PlanarSourcePlane | undefined,
  viewState: PlanarViewState | undefined,
  imageIssues: FidelityIssue[] | undefined
): PlanarLayerPlace {
  const place = layerImages.getPlaceOfImage(
    rendering.currentImageIdIndex,
    plane,
    viewState
  );

  clearLayerPlace(rendering, imageIssues);

  if (place.state === 'elsewhere') {
    rendering.excludeFromFidelity = true;
  } else if (
    place.state === 'otherPlane' &&
    rendering.appearance?.visible !== false
  ) {
    rendering.fidelityIssues = [
      {
        code: 'planeNotInLayer',
        message:
          'A layer is not shown in this plane, because its images do not form a regular volume.',
      },
    ];
  }

  return place;
}

/**
 * The view state of a layer that becomes the source, so that the viewport stays
 * on its place. The slice of the source before is an index of the images of
 * that source, and says nothing of the slices of another series. A layer that
 * is drawn from its images goes to the image nearest to that place, and to the
 * plane of its images when the source showed another one.
 *
 * @param plane - The plane that the source before showed
 */
export function getViewStateOfNextSource(
  rendering: { layerImages?: PlanarLayerImages; currentImageIdIndex: number },
  isVolume: boolean,
  plane: PlanarSourcePlane | undefined,
  viewState: PlanarViewState
): Partial<PlanarViewState> {
  if (isVolume) {
    return plane?.focalPoint && viewState.slice?.kind === 'stackIndex'
      ? {
          slice: {
            kind: 'volumePoint',
            sliceWorldPoint: [...plane.focalPoint] as Point3,
          },
        }
      : {};
  }

  if (!rendering.layerImages) {
    return {};
  }

  const nearest = rendering.layerImages.getNearestImageIdIndex(
    plane,
    viewState
  );

  return {
    slice: {
      kind: 'stackIndex',
      imageIdIndex: nearest ?? rendering.currentImageIdIndex,
    },
    ...(nearest === undefined && { orientation: OrientationAxis.ACQUISITION }),
  };
}

/** Undoes `placeLayerImage`, as for a layer that becomes the source. */
export function clearLayerPlace(
  rendering: PlanarLayerRendering,
  imageIssues: FidelityIssue[] | undefined
): void {
  rendering.excludeFromFidelity = false;
  rendering.fidelityIssues = imageIssues;
}

/** The plane of an image by its metadata, or undefined when it does not say. */
export function getPlaneOfImage(
  imageId: string | undefined
): PlanarSourcePlane | undefined {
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
): LayerImage | undefined {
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
  const center = vec3.clone(plane.imagePositionPatient);

  vec3.scaleAndAdd(center, center, rowCosines, width / 2);
  vec3.scaleAndAdd(center, center, columnCosines, height / 2);

  const normal = vec3.cross(vec3.create(), rowCosines, columnCosines);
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
  images: LayerImage[]
): LayerImage[][] {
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
 * Sets how far each image of a time point shows, see `PlanarLayerImages`, and
 * gives whether several images lie at one place.
 */
function setReach(images: LayerImage[]): boolean {
  let sharesPlace = false;
  const stacks: LayerImage[][] = [];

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

    // The images at one position have the same neighbours.
    for (let start = 0; start < slices.length; ) {
      let end = start;

      while (end < gaps.length && gaps[end] <= tolerance) {
        end++;
      }

      const nearer = Math.min(
        gaps[start - 1] ?? Infinity,
        gaps[end] ?? Infinity
      );

      for (; start <= end; start++) {
        const { image } = slices[start];

        image.reach = Math.min(nearer, Math.max(usual, image.thickness)) / 2;
      }
    }
  }

  return sharesPlace;
}

/** How far along the view an image lies from the plane of the source. */
function getDistance(
  { center }: LayerImage,
  { focalPoint, viewPlaneNormal }: PlanarSourcePlane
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
function isParallel(image: LayerImage, plane: PlanarSourcePlane): boolean {
  const cosine = Math.min(
    1,
    Math.abs(vec3.dot(image.normal, plane.viewPlaneNormal))
  );

  return (
    cosine > 0.5 &&
    Math.sqrt(1 - cosine * cosine) * image.halfDiagonal <
      Math.max(image.reach, image.tolerance)
  );
}

function isInReach(image: LayerImage, distance: number): boolean {
  return Math.abs(distance) <= image.reach + image.tolerance;
}

function getPlace(
  image: LayerImage,
  plane: PlanarSourcePlane
): PlanarLayerPlace {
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
  images: LayerImage[],
  plane: PlanarSourcePlane,
  shownOnly = false
): LayerImage | undefined {
  let nearest: LayerImage | undefined;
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
