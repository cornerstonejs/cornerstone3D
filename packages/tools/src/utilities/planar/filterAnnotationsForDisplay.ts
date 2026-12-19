import { imagePlaneNormal } from '@cornerstonejs/core/utilities/getImageDataMetadata';
import {
  readSliceBand,
  type SliceBand,
} from '@cornerstonejs/core/utilities/sliceBand';
import { annotationEntry } from '../../stateManagement/records';
import { filterFindings } from '../../display/evaluation';
import type { Types } from '@cornerstonejs/core';
import { Enums, displaySetRegistry, metaData } from '@cornerstonejs/core';

import {
  isAnnotationOnSlice,
  isPlacedByPoints,
} from './filterAnnotationsWithinSlice';
import type { Annotation, Annotations } from '../../types';

/**
 * Given the viewport and the annotations, it filters the annotations array and only
 * return those annotation that should be displayed on the viewport.
 *
 * The scope of the viewport decides first which annotations belong to it
 * (`filterFindings`: its scope rules, the eyes and the frame of reference);
 * then their place decides which of those are on the slice on display. A
 * planar viewport decides it by one geometric test, the same whether it
 * draws the images or cuts the slice from their volume
 * (`isAnnotationOnSlice`, as in 3D Slicer): the slice reaches half the
 * distance to the next slice on each side, a Probe, a drag probe or another
 * tool built on the Probe shows in any orientation when its point lies
 * there, and a shape with a plane, also of one point, shows on each slice
 * that the depths of its points reach, when its plane is parallel to the
 * slice. Its reference decides for the others: an annotation on the canvas
 * shows; one with a range of slices (a `multiSliceReference`, which
 * `AnnotationMultiSlice` sets) shows on the slices of its range; one that
 * no point places shows by what its reference names. On a slice that its
 * place cannot tell from other images of the viewport (images without a
 * position, the frames of a cine at one position), an annotation that
 * names an image shows on that image only.
 *
 * With `withNavigation`, `withOrientation` or `asVolume` the options ask
 * whether the viewport could show an annotation after it moves or turns,
 * which the reference check of the viewport answers, with the handle points
 * of each annotation in the `points` option. So does a viewport that has no
 * slice, as a video, a whole slide image, an ECG or a 3D viewport. The
 * filter asks one check of the viewport (`getReferenceViewableCheck`) for
 * all the annotations, so that the facts of the drawn view are read once for
 * a filter and not once for each annotation.
 * @param annotations - Annotations
 * @returns A filtered version of the annotations.
 */
export default function filterAnnotationsForDisplay(
  viewport: Types.IViewport,
  annotations: Annotations,
  filterOptions: Types.ReferenceCompatibleOptions = {}
): Annotations {
  if (!annotations.length) return [];
  const band = readSliceBandFor(viewport, filterOptions);

  // The two tests are independent of each other. On an MPR pane most
  // imported contours lie on another slice, and the geometric test rejects
  // them more cheaply than their segment, scope and eyes resolve.
  return band
    ? filterFindings(
        viewport,
        filterByPlace(viewport, annotations, filterOptions, band)
      )
    : filterByPlace(
        viewport,
        filterFindings(viewport, annotations),
        filterOptions,
        band
      );
}

/**
 * Filters annotations by their place: on the slice on display of a planar
 * viewport by the geometric test, and by the reference check of the viewport
 * otherwise, as `filterAnnotationsForDisplay` describes.
 */
export function filterByPosition(
  viewport: Types.IViewport,
  annotations: Annotations,
  filterOptions: Types.ReferenceCompatibleOptions = {}
): Annotations {
  return filterByPlace(
    viewport,
    annotations,
    filterOptions,
    readSliceBandFor(viewport, filterOptions)
  );
}

function filterByPlace(
  viewport: Types.IViewport,
  annotations: Annotations,
  filterOptions: Types.ReferenceCompatibleOptions,
  band: SliceBand | undefined
): Annotations {
  if (!annotations.length) return [];
  const isViewable = createAnnotationViewableCheck(viewport);

  if (!band) {
    return annotations.filter((annotation) =>
      isViewable(annotation, filterOptions)
    );
  }

  let imageIds: string[] | undefined;

  return annotations.filter((annotation) => {
    if (annotation.data?.isCanvasAnnotation) {
      return true;
    }

    if (
      hasSliceRange(annotation) ||
      !isPlacedByPoints(annotation) ||
      (band.byImage && namesImage(annotation))
    ) {
      return isViewable(annotation, filterOptions);
    }

    imageIds ??=
      (viewport as { getImageIds?: () => string[] }).getImageIds?.() ?? [];

    return isAnnotationOnSlice(annotation, band, imageIds);
  });
}

/**
 * The slice band of the slice on display, when the options ask about that
 * slice and the viewport has one (a planar viewport that shows a slice).
 */
function readSliceBandFor(
  viewport: Types.IViewport,
  filterOptions: Types.ReferenceCompatibleOptions
): SliceBand | undefined {
  const { withNavigation, withOrientation, asVolume } = filterOptions;

  return withNavigation || withOrientation || asVolume
    ? undefined
    : readSliceBand(viewport);
}

/**
 * Whether an annotation has a range of slices: the end of the range in the
 * `multiSliceReference` of its metadata.
 */
function hasSliceRange(annotation: Annotation): boolean {
  return Boolean(annotation.metadata?.multiSliceReference);
}

/** Whether an annotation names an image, by its id or its URI. */
function namesImage(annotation: Annotation): boolean {
  const { referencedImageId, referencedImageURI } = annotation.metadata ?? {};

  return Boolean(referencedImageId || referencedImageURI);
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
