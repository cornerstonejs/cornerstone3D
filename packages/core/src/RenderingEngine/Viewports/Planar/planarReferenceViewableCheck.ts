import { vec3 } from 'gl-matrix';
import { MetadataModules } from '../../../enums';
import * as metaData from '../../../metaData';
import type {
  Point3,
  ReferenceViewableCheck,
  ViewReference,
} from '../../../types';
import { getImageFrame } from '../../../utilities/imageFrame';
import {
  isPointInSliceBand,
  type SliceBand,
} from '../../../utilities/sliceBand';
import {
  getReferencedImageIdOfContexts,
  isOnTurnedSlice,
  isViewReferenceViewable,
  isViewReferenceViewableAsVolume,
  type ViewReferenceContext,
} from '../viewReferenceCompatibility';
import {
  getPlanarImageReferenceForStack,
  getPlanarReferenceForViewableCheck,
  hasNonFiniteViewReferenceGeometry,
  locatesOnlyByPoint,
} from './planarViewReference';

/**
 * Makes the check that `PlanarViewport.getReferenceViewableCheck` gives, whose
 * rules are written there. What only some references need is asked for at the
 * first of them, once for all references.
 *
 * @param args.currentImageId - The image on display, if the view shows one.
 * @param args.viewContexts - What the viewport has mounted and shows of it.
 * @param args.canSourceTurn - Whether the source can show another plane.
 * @param args.createSliceBand - The slice on display as a part of the world.
 * @param args.getFocalPoint - The focal point of the view on display.
 */
export function createPlanarReferenceViewableCheck(args: {
  currentImageId: string | undefined;
  viewContexts: ViewReferenceContext[];
  canSourceTurn: () => boolean;
  createSliceBand: () => SliceBand | undefined;
  getFocalPoint: () => Point3 | undefined;
}): ReferenceViewableCheck {
  const { currentImageId } = args;
  const canTurn = once(args.canSourceTurn);
  const getBand = once(args.createSliceBand);
  const getFocalPoint = once(args.getFocalPoint);
  const isNearSliceOnDisplay = (point: Point3): boolean => {
    const band = getBand();

    return Boolean(band) && isPointInSliceBand(band, point);
  };
  const contexts = args.viewContexts.map((reference) => ({
    ...reference,
    isPointOnSlice: isNearSliceOnDisplay,
  }));

  return (viewRef, options = {}) => {
    if (!viewRef || hasNonFiniteViewReferenceGeometry(viewRef)) {
      return false;
    }

    // The phase of a reference that names one still counts.
    if (
      currentImageId &&
      viewRef.referencedImageId === currentImageId &&
      viewRef.dimensionGroupNumber === undefined
    ) {
      return true;
    }

    const checkOptions = {
      ...options,
      withOrientation: Boolean(
        options.asVolume || (options.withOrientation && canTurn())
      ),
    };
    const reference = currentImageId
      ? getPlanarReferenceForViewableCheck(viewRef)
      : withPlaneOfImage(getPlanarReferenceForViewableCheck(viewRef), contexts);

    if (locatesOnlyByPoint(viewRef)) {
      if (!isViewReferenceViewable(reference, contexts, checkOptions)) {
        return (
          Boolean(options.asVolume) &&
          isViewReferenceViewableAsVolume(reference, contexts)
        );
      }

      const points = viewRef.cameraFocalPoint
        ? [viewRef.cameraFocalPoint]
        : (options.points ?? []);

      if (!points.length || options.withNavigation || options.asVolume) {
        return true;
      }

      if (checkOptions.withOrientation) {
        return points.every((point) =>
          isOnTurnedSlice(point, viewRef.viewPlaneNormal, {
            cameraFocalPoint: getFocalPoint(),
          })
        );
      }

      return points.every(isNearSliceOnDisplay);
    }

    const imageReference =
      currentImageId && options.withNavigation
        ? getPlanarImageReferenceForStack(reference)
        : undefined;

    return (
      isViewReferenceViewable(reference, contexts, checkOptions) ||
      Boolean(
        imageReference &&
          isViewReferenceViewable(imageReference, contexts, checkOptions)
      ) ||
      (Boolean(options.asVolume) &&
        isViewReferenceViewableAsVolume(reference, contexts))
    );
  };
}

/** A function that asks another one at its first call and keeps the answer. */
function once<T>(ask: () => T): () => T {
  let answer: { value: T } | undefined;

  return () => (answer ??= { value: ask() }).value;
}

/**
 * A reference that names an image and no plane, with the plane of that
 * image, for a view across the images: an image lies in its own plane, so
 * such a view shows it only after a turn.
 */
function withPlaneOfImage(
  viewRef: ViewReference,
  contexts: ViewReferenceContext[]
): ViewReference {
  if (viewRef.viewPlaneNormal || viewRef.planeRestriction) {
    return viewRef;
  }

  const imageId =
    getReferencedImageIdOfContexts(viewRef, contexts) ??
    viewRef.referencedImageId;
  const plane = imageId
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageId)
    : undefined;

  if (plane?.rowCosines?.length !== 3 || plane.columnCosines?.length !== 3) {
    return viewRef;
  }

  const { rowCosines, columnCosines } = getImageFrame(plane);

  return {
    ...viewRef,
    viewPlaneNormal: [
      ...vec3.cross(vec3.create(), rowCosines, columnCosines),
    ] as Point3,
  };
}
