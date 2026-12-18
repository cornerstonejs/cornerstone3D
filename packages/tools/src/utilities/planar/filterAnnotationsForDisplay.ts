import { imagePlaneNormal } from '@cornerstonejs/core/utilities/getImageDataMetadata';
import { annotationEntry } from '../../stateManagement/records';
import { filterFindings } from '../../display/evaluation';
import type { Types, PlanarViewport } from '@cornerstonejs/core';
import {
  Enums,
  utilities as csUtils,
  displaySetRegistry,
  metaData,
} from '@cornerstonejs/core';

import { onSlice } from './filterAnnotationsWithinSlice';
import getViewportICamera from '../getViewportICamera';
import type { Annotation, Annotations } from '../../types';
import { getViewportDrawing } from '../../internal/viewportDrawing';

/**
 * Given the viewport and the annotations, it filters the annotations array and only
 * return those annotation that should be displayed on the viewport.
 * A viewport that checks references by `isReferenceViewable` also gets the
 * handle points of each annotation in the `points` option. The filter asks
 * one check of the viewport (`getReferenceViewableCheck`) for all the
 * annotations, so that the facts of the drawn view are read once for a
 * filter and not once for each annotation.
 *
 * An annotation with a range of slices (a `multiSliceReference` in its
 * metadata, which `AnnotationMultiSlice` sets) shows on the slices of the
 * range and not on the others, in volume mode as in stack mode: the viewport
 * decides it by its reference. A range of images shows on the slices that
 * show those images. A range of slices of a volume in another plane counts in
 * the slices of that plane of that volume: it shows on those slices of a
 * viewport that shows the volume in that plane, and not in another plane.
 * @param annotations - Annotations
 * @returns A filtered version of the annotations.
 */
export default function filterAnnotationsForDisplay(
  viewport: Types.IViewport,
  annotations: Annotations,
  filterOptions: Types.ReferenceCompatibleOptions = {}
): Annotations {
  // On an MPR pane most imported contours are on another slice or
  // plane. Reject those with the same geometric test before resolving
  // their segment, scope and presentation. Range and stack references
  // still use the collection and source checks before the viewport check.
  if (
    annotations.length &&
    getViewportDrawing(viewport) === 'volume' &&
    annotations.every(
      (item) => item.metadata && item.data && !hasSliceRange(item)
    )
  ) {
    return filterFindings(viewport, volumeSlice(viewport, annotations));
  }
  return filterByPosition(
    viewport,
    filterFindings(viewport, annotations),
    filterOptions
  );
}

function volumeSlice(viewport: Types.IViewport, annotations: Annotations) {
  const camera = getViewportICamera(viewport) as Types.ICamera;
  const { spacingInNormalDirection } =
    csUtils.getTargetVolumeAndSpacingInNormalDir(
      viewport as PlanarViewport,
      camera
    );
  return onSlice(annotations, camera, spacingInNormalDirection);
}

/** Apply slice, range and plane checks. */
export function filterByPosition(
  viewport: Types.IViewport,
  annotations: Annotations,
  filterOptions: Types.ReferenceCompatibleOptions = {}
): Annotations {
  if (!annotations.length) return [];
  // Volume-backed viewports project annotations GEOMETRICALLY: an annotation
  // drawn on any viewport sharing the volume / frame of reference renders onto
  // this slice when it lies within it (parallel plane + world-space proximity).
  // This covers PLANAR viewports in volume mode (MPR), which MUST use this
  // geometric path rather than the index-based isReferenceViewable below: a
  // measurement drawn in vtkImage/stack mode carries a STACK sliceIndex that
  // never matches the MPR volume's currentImageIdIndex, so the index check rejects it -- but the
  // world-space slice proximity still holds, so the geometric path renders it
  // across to MPR exactly as legacy did. (ohifohifnextapi-23b)
  if (getViewportDrawing(viewport) === 'volume') {
    const annotationsWithinSlice = new Set(
      volumeSlice(
        viewport,
        annotations.filter((annotation) => !hasSliceRange(annotation))
      )
    );
    const isRangeViewable = createAnnotationViewableCheck(viewport);

    return annotations.filter((annotation) =>
      hasSliceRange(annotation)
        ? isRangeViewable(annotation, filterOptions)
        : annotationsWithinSlice.has(annotation)
    );
  }
  const isViewable = createAnnotationViewableCheck(viewport);

  return annotations.filter((annotation) =>
    isViewable(annotation, filterOptions)
  );
}

/**
 * Whether an annotation has a range of slices: the end of the range in the
 * `multiSliceReference` of its metadata.
 */
function hasSliceRange(annotation: Annotation): boolean {
  return Boolean(annotation.metadata?.multiSliceReference);
}

/**
 * Whether the viewport shows an annotation by its reference, with the handle
 * points of the annotation in the `points` option. The check of the viewport
 * is made on the first annotation that needs it, so a filter of annotations
 * that are all hidden or on the canvas reads nothing of the view.
 */
function createAnnotationViewableCheck(
  viewport: Types.IViewport
): (
  annotation: Annotation,
  filterOptions: Types.ReferenceCompatibleOptions
) => boolean {
  let isReferenceViewable: Types.ReferenceViewableCheck | undefined;
  let localSets: Set<string>;

  return (annotation, filterOptions) => {
    if (annotation.data.isCanvasAnnotation) {
      return true;
    }
    const { data, metadata } = annotation;
    const points = data.handles?.points?.length
      ? data.handles.points
      : data.contour?.polyline;
    isReferenceViewable ??= viewport.getReferenceViewableCheck();
    const options = points?.length
      ? { ...filterOptions, points }
      : filterOptions;
    if (
      !annotationEntry(annotation.annotationUID) ||
      hasSliceRange(annotation)
    ) {
      return isReferenceViewable(metadata, options);
    }

    localSets ??= new Set(
      viewport.getDisplaySets?.().map(({ displaySetId }) => displaySetId)
    );
    const imageSets = metadata.referencedImageId
      ? displaySetRegistry?.findIds?.(metadata.referencedImageId)
      : undefined;
    // Keep local image identity, including different time frames on one plane.
    if (imageSets?.some((id) => localSets.has(id))) {
      return isReferenceViewable(metadata, options);
    }

    const {
      FrameOfReferenceUID,
      displaySetId,
      dimensionGroupNumber,
      planeRestriction,
    } = metadata;
    const otherSeries = displaySetId
      ? !localSets.has(displaySetId)
      : Boolean(imageSets?.length);
    // Older imported annotations sometimes only have the frame ID.
    // Use the same frame metadata as the reconstructed slice check.
    const viewPlaneNormal =
      metadata.viewPlaneNormal ??
      (otherSeries && metadata.referencedImageId && !planeRestriction
        ? imagePlaneNormal(
            metaData.get('imagePlaneModule', metadata.referencedImageId)
          )
        : undefined);
    // Scope has already admitted this series. A CT image ID and slice index
    // have no meaning on PET. Project only a known world plane or point,
    // using the actual distance to each adjacent image on irregular grids.
    const sharedPlane =
      otherSeries &&
      viewport.type === Enums.ViewportType.PLANAR &&
      FrameOfReferenceUID &&
      !data.segmentation &&
      (viewPlaneNormal ||
        planeRestriction ||
        (!metadata.referencedImageId && points?.length === 1));
    if (points?.length && (sharedPlane || !metadata.referencedImageId)) {
      const reference = sharedPlane
        ? {
            FrameOfReferenceUID,
            viewPlaneNormal,
            planeRestriction,
            dimensionGroupNumber,
          }
        : metadata;
      return isReferenceViewable(
        {
          ...reference,
          cameraFocalPoint: planeRestriction?.point ?? points[0],
        },
        { ...options, asNearbyProjection: true }
      );
    }
    return isReferenceViewable(metadata, { ...options, asOverlay: true });
  };
}
