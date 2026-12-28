import { vec3 } from 'gl-matrix';
import type { mat3 } from 'gl-matrix';
import type {
  CPUIImageData,
  Point3,
  ReferenceCompatibleOptions,
  ViewReference,
} from '../../types';
import type { PlaneRestriction } from '../../types/IViewport';
import { EPSILON } from '../../constants';
import { MetadataModules } from '../../enums';
import * as metaData from '../../metaData';
import getSpacingInNormalDirection from '../../utilities/getSpacingInNormalDirection';
import { isEarlierImagesFrameOfReferenceUID } from '../../utilities/getImagesFrameOfReferenceUID';
import imageIdToURI from '../../utilities/imageIdToURI';
import { getImageFrame, hasUnusableFrame } from '../../utilities/imageFrame';
import isEqual from '../../utilities/isEqual';

export type ViewReferenceContext = {
  allowAnyImageReference?: boolean;
  /**
   * Whether a point lies within the slice on display, for nearby
   * projections: a planar view measures half the distance to the
   * neighbouring slice on each side.
   */
  isPointOnSlice?: (point: Point3) => boolean;
  cameraFocalPoint?: Point3;
  /**
   * A planar view, however it draws: it takes a reference of other data
   * that names no image by its plane, and places a reference by the image,
   * the plane restriction or the focal point that it names before its slice
   * index. The slice index counts in the slices of the view only for a
   * reference that nothing else places, and for a range of slices.
   */
  planar?: boolean;
  /** A stack navigates to an entry in its image list, even if it has a volume id. */
  sliceIndexIsImageIndex?: boolean;
  currentImageIdIndex?: number;
  /** Read the requested group without changing the volume or any pane. */
  getDimensionGroupImageIds?: (dimensionGroupNumber: number) => string[];
  displaySetId?: string;
  displaySetIds?: string[];
  dimensionGroupNumber?: number;
  frameOfReferenceUID?: string;
  /** The image of each slice, `undefined` for a slice without one. */
  imageIds?: (string | undefined)[];
  /**
   * Image URIs that name the data as a whole and not one of its slices: the
   * images of a whole slide, or a video without a frame number. A reference
   * to one of them shows on every slice.
   */
  imageURIs?: string[];
  numDimensionGroups?: number;
  /**
   * The number of slices of the view along its view plane normal, in which
   * the slice index of a reference counts. A view of a volume across its
   * images has more or fewer slices than images. Without it the slices are
   * the image ids.
   */
  numberOfSlices?: number;
  viewPlaneNormal?: Point3;
  volumeId?: string;
  volumeIds?: string[];
};

/**
 * Standard BaseViewport compatibility predicate for view references.
 */
export function isViewReferenceViewable(
  viewRef: ViewReference,
  contexts: ViewReferenceContext[],
  options: ReferenceCompatibleOptions = {}
): boolean {
  if (!viewRef) {
    return false;
  }

  return contexts.some((context) =>
    isReferenceViewableInContext(viewRef, context, options)
  );
}

/**
 * Whether a stack could show a view reference if it showed its images as a
 * volume, which the option `asVolume` asks. As on the legacy stack viewport,
 * a reference that names no image is viewable when it names a volume or a
 * frame of reference and is in the frame of reference of the stack. Its
 * plane and its slice index are not asked: a volume turns and moves to them.
 * A reference that names an image by its URI only is viewable so when the
 * stack has that image.
 */
export function isViewReferenceViewableAsVolume(
  viewRef: ViewReference,
  contexts: ViewReferenceContext[]
): boolean {
  if (
    !viewRef ||
    viewRef.referencedImageId ||
    !(viewRef.volumeId || viewRef.FrameOfReferenceUID)
  ) {
    return false;
  }

  return contexts.some(
    (context) =>
      isFrameOfReferenceCompatible(viewRef, context) &&
      (!viewRef.referencedImageURI || hasReferencedImage(viewRef, context)) &&
      (!viewRef.planeRestriction ||
        isPlaneRestrictionViewable(viewRef.planeRestriction, viewRef, context, {
          withOrientation: true,
          withNavigation: true,
        }))
  );
}

/**
 * The dimension group on display and the number of dimension groups of a dynamic
 * volume or a video. A volume that says it is not dynamic, as a dynamic
 * volume of one dimension group does, has none, as on the 5.x volume viewport.
 */
export function getDimensionGroupReferenceContext(
  value: unknown
): Pick<ViewReferenceContext, 'dimensionGroupNumber' | 'numDimensionGroups'> {
  const candidate = value as
    | {
        dimensionGroupNumber?: unknown;
        numDimensionGroups?: unknown;
        isDynamicVolume?: () => boolean;
      }
    | undefined;
  if (candidate?.isDynamicVolume?.() === false) {
    return {
      dimensionGroupNumber: undefined,
      numDimensionGroups: undefined,
    };
  }
  const dimensionGroupNumber = toPositiveInteger(
    candidate?.dimensionGroupNumber
  );
  const numDimensionGroups = toPositiveInteger(candidate?.numDimensionGroups);

  return {
    dimensionGroupNumber,
    numDimensionGroups,
  };
}

function isReferenceViewableInContext(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  if (!isFrameOfReferenceCompatible(viewRef, context)) {
    return false;
  }

  if (
    !isDisplaySetIdCompatible(viewRef, context) ||
    !isVolumeIdCompatible(viewRef, context)
  ) {
    return isOtherDataReferenceViewable(viewRef, context, options);
  }

  if (!isPlaneCompatible(viewRef, context, options)) {
    return false;
  }

  if (!isDimensionGroupCompatible(viewRef, context, options)) {
    return false;
  }

  const group = viewRef.dimensionGroupNumber;
  const images =
    options.withNavigation &&
    group &&
    context.dimensionGroupNumber &&
    group !== context.dimensionGroupNumber &&
    context.getDimensionGroupImageIds?.(group);
  const destination = images ? { ...context, imageIds: images } : context;
  if (!isReferencedImageCompatible(viewRef, destination, options)) {
    return false;
  }

  if (isSliceIndexOfContext(viewRef, context)) {
    return isSliceIndexCompatible(viewRef, context, options);
  }

  return (
    !context.planar ||
    viewRef.sliceIndex === undefined ||
    !viewRef.cameraFocalPoint ||
    Boolean(getReferencedImageURIs(viewRef).length) ||
    Boolean(viewRef.planeRestriction) ||
    isPointOfSliceViewable(viewRef.cameraFocalPoint, viewRef, context, options)
  );
}

/**
 * Whether the slice index of a reference counts in the slices of a context.
 *
 * A planar view counts its slices in the order of its image ids where it
 * draws the images, and along its view where it cuts them from their volume,
 * so one image can have two slice indices. It places a reference by the
 * image, the plane restriction or the focal point that it names, which are
 * the same either way, and counts the slice index only of a reference that
 * nothing else places, as `{ sliceIndex }`, and of a range of slices
 * (`multiSliceReference`) without an image, whose focal point is only its
 * first slice.
 *
 * Another view counts the slice index of a reference that counts the same
 * way: one with a volume id along a view of a volume, one without in image
 * ids. Across the two, the image and the plane restriction decide, and a
 * reference with neither keeps its slice index.
 */
function isSliceIndexOfContext(
  viewRef: ViewReference,
  context: ViewReferenceContext
): boolean {
  const namesImage = getReferencedImageURIs(viewRef).length > 0;

  if (context.planar) {
    return (
      !namesImage &&
      (Boolean(viewRef.multiSliceReference) ||
        (!viewRef.planeRestriction && !viewRef.cameraFocalPoint))
    );
  }

  return (
    Boolean(viewRef.volumeId) === Boolean(context.volumeId) ||
    (!namesImage && !viewRef.planeRestriction)
  );
}

/**
 * Whether a reference of another display set or of another volume shows in a
 * context, as a stack and a volume of one series. The legacy stack and volume
 * viewports, which had no display set ids, took such a reference by the image
 * that it names, which the context must have, and the volume viewport took a
 * reference that names no image by its plane. The data of the reference is
 * not read, so its display set need not be registered any more, nor its
 * volume be in the cache. The plane of the reference must be one that the
 * context shows, and its slice index counts in the other data and is not
 * asked.
 */
function isOtherDataReferenceViewable(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  const isShown = getReferencedImageURIs(viewRef).length
    ? hasReferencedImage(viewRef, context)
    : isPlaneOfContext(viewRef, context, options);

  if (!isShown) {
    return false;
  }

  const {
    displaySetId: _displaySetId,
    volumeId: _volumeId,
    sliceIndex: _sliceIndex,
    ...reference
  } = viewRef;

  return (
    isPlaneCompatible(reference, context, options) &&
    isReferencedImageCompatible(reference, context, options) &&
    isDimensionGroupCompatible(reference, context, options)
  );
}

/**
 * Whether a reference that names no image names a plane of a context that
 * shows a plane of its frame of reference (a planar view, or a view of a
 * volume): it has a view plane normal or a plane restriction, and, without
 * orientation and navigation, its point (that of its plane restriction, else
 * its focal point) lies on the slice on display.
 */
function isPlaneOfContext(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  if (
    !(context.planar || context.volumeId) ||
    (!viewRef.viewPlaneNormal && !viewRef.planeRestriction)
  ) {
    return false;
  }

  const point = viewRef.planeRestriction?.point ?? viewRef.cameraFocalPoint;

  if (!point || options.withNavigation) {
    return true;
  }

  if (options.withOrientation) {
    return (
      !context.planar ||
      isOnTurnedSlice(
        point,
        viewRef.viewPlaneNormal ??
          getPlaneRestrictionNormal(viewRef.planeRestriction),
        context
      )
    );
  }

  const { cameraFocalPoint, viewPlaneNormal } = context;

  return Boolean(
    cameraFocalPoint &&
      viewPlaneNormal &&
      isEqual(
        0,
        vec3.dot(
          vec3.sub(
            vec3.create(),
            point as unknown as vec3,
            cameraFocalPoint as unknown as vec3
          ),
          viewPlaneNormal as unknown as vec3
        )
      )
  );
}

/**
 * The image id of a context that a reference names, by its image id or by
 * its URI, or undefined when no context has that image.
 */
export function getReferencedImageIdOfContexts(
  viewRef: ViewReference,
  contexts: ViewReferenceContext[]
): string | undefined {
  const referencedImageURIs = getReferencedImageURIs(viewRef);

  if (!referencedImageURIs.length) {
    return;
  }

  for (const context of contexts) {
    const sliceIndex = getImageIndexOfURIs(context, referencedImageURIs);

    if (sliceIndex !== -1) {
      return context.imageIds[sliceIndex];
    }
  }
}

/**
 * Whether the image that a reference names is among the image ids of a
 * context, or among the image URIs of its data as a whole.
 */
function hasReferencedImage(
  viewRef: ViewReference,
  context: ViewReferenceContext
): boolean {
  const referencedImageURIs = getReferencedImageURIs(viewRef);

  if (!referencedImageURIs.length) {
    return false;
  }

  if (
    context.imageURIs?.some((imageURI) =>
      referencedImageURIs.includes(imageURI)
    )
  ) {
    return true;
  }

  return getImageIndexOfURIs(context, referencedImageURIs) !== -1;
}

/**
 * Whether a reference is in the frame of reference of a context: it names
 * none, or one that `isFrameOfReferenceUIDOfContext` takes.
 */
function isFrameOfReferenceCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext
): boolean {
  return (
    !viewRef.FrameOfReferenceUID ||
    isFrameOfReferenceUIDOfContext(
      viewRef.FrameOfReferenceUID,
      viewRef,
      context
    )
  );
}

/**
 * Whether a frame of reference that a reference names, at its top or in its
 * plane restriction, is that of a context: the same, or the name made up for
 * the images of the context before that name took a SHA-256 digest, when the
 * reference names one of those images (`isEarlierImagesFrameOfReferenceUID`),
 * as a reference saved then.
 */
function isFrameOfReferenceUIDOfContext(
  frameOfReferenceUID: string | undefined,
  viewRef: ViewReference,
  context: ViewReferenceContext
): boolean {
  return (
    frameOfReferenceUID === context.frameOfReferenceUID ||
    (isEarlierImagesFrameOfReferenceUID(
      frameOfReferenceUID,
      context.imageIds?.includes(undefined)
        ? context.imageIds.filter(Boolean)
        : context.imageIds
    ) &&
      getImageIndexOfURIs(context, getReferencedImageURIs(viewRef)) !== -1)
  );
}

/**
 * Whether a reference names the data of a context: its display set, or its
 * volume under another display set id. Two display sets of one volume show
 * the same voxels, so the plane and the slice index of the reference count in
 * both, as on the legacy volume viewport, which had no display set id.
 */
function isDisplaySetIdCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext
): boolean {
  if (!viewRef.displaySetId) {
    return true;
  }

  return (
    getContextDisplaySetIds(context).includes(viewRef.displaySetId) ||
    Boolean(
      viewRef.volumeId &&
        getContextVolumeIds(context).includes(viewRef.volumeId)
    )
  );
}

function isVolumeIdCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext
): boolean {
  if (!viewRef.volumeId) {
    return true;
  }

  return getContextVolumeIds(context).includes(viewRef.volumeId);
}

function isPlaneCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  // The restriction and the top level orientation are two separate limits, and
  // the code applies both. A restriction that pins no orientation, which is
  // what one point gives, therefore does not make every view compatible.
  if (
    viewRef.planeRestriction &&
    !isPlaneRestrictionViewable(
      viewRef.planeRestriction,
      viewRef,
      context,
      options
    )
  ) {
    return false;
  }

  if (!viewRef.viewPlaneNormal) {
    return true;
  }

  const { viewPlaneNormal } = context;

  if (!viewPlaneNormal) {
    return false;
  }

  return (
    isAlongViewPlaneNormal(viewRef.viewPlaneNormal, viewPlaneNormal) ||
    Boolean(options.withOrientation)
  );
}

/**
 * Whether a reference names a plane that is not a plane of the view: its
 * view plane normal is not along the view plane normal, or, without one, an
 * in-plane vector of its plane restriction is not across it.
 */
function isOfOtherPlane(
  viewRef: ViewReference,
  viewPlaneNormal: Point3
): boolean {
  if (viewRef.viewPlaneNormal) {
    return !isAlongViewPlaneNormal(viewRef.viewPlaneNormal, viewPlaneNormal);
  }

  const { inPlaneVector1, inPlaneVector2 } = viewRef.planeRestriction ?? {};

  return [inPlaneVector1, inPlaneVector2].some(
    (vector) =>
      vector &&
      !isEqual(
        0,
        vec3.dot(viewPlaneNormal as unknown as vec3, vector as unknown as vec3)
      )
  );
}

/**
 * Whether a normal is the view plane normal or its opposite, so that a
 * reference with that normal lies in the planes of the view.
 */
function isAlongViewPlaneNormal(
  normal: Point3,
  viewPlaneNormal: Point3
): boolean {
  return (
    isEqual(normal, viewPlaneNormal) ||
    isEqual(
      vec3.negate(vec3.create(), viewPlaneNormal as unknown as vec3) as Point3,
      normal
    )
  );
}

/**
 * Whether the plane restriction of a reference is viewable in a context: in
 * its frame of reference (`isFrameOfReferenceUIDOfContext`), then along the
 * view and, without `withNavigation`, through its focal point.
 */
function isPlaneRestrictionViewable(
  planeRestriction: PlaneRestriction,
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  if (
    !isFrameOfReferenceUIDOfContext(
      planeRestriction.FrameOfReferenceUID,
      viewRef,
      context
    )
  ) {
    return false;
  }

  if (options.withOrientation) {
    return (
      !context.planar ||
      Boolean(options.withNavigation) ||
      isOnTurnedSlice(
        planeRestriction.point,
        getPlaneRestrictionNormal(planeRestriction) ?? viewRef.viewPlaneNormal,
        context
      )
    );
  }

  const { cameraFocalPoint, viewPlaneNormal } = context;

  if (!cameraFocalPoint || !viewPlaneNormal) {
    return false;
  }

  if (
    planeRestriction.inPlaneVector1 &&
    !isEqual(
      0,
      vec3.dot(
        viewPlaneNormal as unknown as vec3,
        planeRestriction.inPlaneVector1 as unknown as vec3
      )
    )
  ) {
    return false;
  }

  if (
    planeRestriction.inPlaneVector2 &&
    !isEqual(
      0,
      vec3.dot(
        viewPlaneNormal as unknown as vec3,
        planeRestriction.inPlaneVector2 as unknown as vec3
      )
    )
  ) {
    return false;
  }

  return isPointOfSliceViewable(
    planeRestriction.point,
    viewRef,
    context,
    options
  );
}

/**
 * Whether a point of a reference lies on the slice on display of a context:
 * on its plane, or with `asNearbyProjection` within the slice
 * (`isPointOnSlice`) for a reference that names no image. With navigation
 * the view goes to it. With orientation alone a planar view turns about its
 * focal point to the plane of the reference (`isOnTurnedSlice`), and moves
 * through no slice.
 */
function isPointOfSliceViewable(
  point: Point3,
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  if (options.withNavigation) {
    return true;
  }

  if (options.withOrientation) {
    return (
      !context.planar ||
      isOnTurnedSlice(
        point,
        viewRef.viewPlaneNormal ??
          getPlaneRestrictionNormal(viewRef.planeRestriction),
        context
      )
    );
  }

  if (
    options.asNearbyProjection &&
    context.isPointOnSlice &&
    !viewRef.referencedImageId &&
    !viewRef.referencedImageURI
  ) {
    return context.isPointOnSlice(point);
  }

  const { cameraFocalPoint, viewPlaneNormal } = context;

  if (!cameraFocalPoint || !viewPlaneNormal) {
    return false;
  }

  const pointVector = vec3.sub(
    vec3.create(),
    point as unknown as vec3,
    cameraFocalPoint as unknown as vec3
  );

  return isEqual(0, vec3.dot(pointVector, viewPlaneNormal as unknown as vec3));
}

/**
 * Whether a point lies on the slice that a planar view shows after it turns
 * to a plane without moving through slices: the plane of that normal through
 * its focal point. Without a normal some turn holds the point.
 */
export function isOnTurnedSlice(
  point: Point3,
  normal: Point3 | undefined,
  context: Pick<ViewReferenceContext, 'cameraFocalPoint'>
): boolean {
  if (!normal) {
    return true;
  }

  const { cameraFocalPoint } = context;

  if (!cameraFocalPoint) {
    return false;
  }

  return isEqual(
    0,
    vec3.dot(
      vec3.sub(
        vec3.create(),
        point as unknown as vec3,
        cameraFocalPoint as unknown as vec3
      ),
      normal as unknown as vec3
    )
  );
}

/** The normal of the plane of a plane restriction with two in-plane vectors. */
function getPlaneRestrictionNormal(
  planeRestriction: PlaneRestriction | undefined
): Point3 | undefined {
  const { inPlaneVector1, inPlaneVector2 } = planeRestriction ?? {};

  if (!inPlaneVector1 || !inPlaneVector2) {
    return;
  }

  const normal = vec3.cross(
    vec3.create(),
    inPlaneVector1 as unknown as vec3,
    inPlaneVector2 as unknown as vec3
  );

  return vec3.length(normal) > 0
    ? ([...vec3.normalize(normal, normal)] as Point3)
    : undefined;
}

function isReferencedImageCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  if (
    viewRef.planeRestriction &&
    viewRef.volumeId &&
    getContextVolumeIds(context).includes(viewRef.volumeId)
  ) {
    return true;
  }

  const referencedImageURIs = getReferencedImageURIs(viewRef);

  if (!referencedImageURIs.length) {
    return true;
  }

  if (
    context.imageURIs?.some((imageURI) =>
      referencedImageURIs.includes(imageURI)
    )
  ) {
    return true;
  }

  const imageURIEntries = context.imageIds?.length
    ? getImageIdsURIEntries(context.imageIds)
    : [];

  if (!imageURIEntries.length) {
    return false;
  }

  const currentImageIdIndex = context.currentImageIdIndex ?? 0;
  const currentImageURIEntry = imageURIEntries[currentImageIdIndex];

  if (imageURIEntryMatches(currentImageURIEntry, referencedImageURIs)) {
    return true;
  }

  if (
    options.asOverlay &&
    viewRef.referencedImageId &&
    context.imageIds?.[currentImageIdIndex] &&
    isImageOnOverlayGeometry(
      context.imageIds[currentImageIdIndex],
      viewRef.referencedImageId
    )
  ) {
    return true;
  }

  const isAnyImageViewable = Boolean(
    context.allowAnyImageReference || options.withNavigation
  );
  const rangeEndImageURIs = viewRef.multiSliceReference
    ? getReferencedImageURIs(viewRef.multiSliceReference)
    : [];

  if (!isAnyImageViewable && !rangeEndImageURIs.length) {
    return false;
  }

  const foundSliceIndex = getImageIndexOfURIs(context, referencedImageURIs);

  if (foundSliceIndex === -1) {
    return false;
  }

  if (isAnyImageViewable) {
    return true;
  }

  const rangeEndSliceIndex = getImageIndexOfURIs(context, rangeEndImageURIs);

  if (rangeEndSliceIndex === -1) {
    return false;
  }

  const start = Math.min(foundSliceIndex, rangeEndSliceIndex);
  const end = Math.max(foundSliceIndex, rangeEndSliceIndex);

  return start <= currentImageIdIndex && currentImageIdIndex <= end;
}

/**
 * Whether the dimension group of a reference is the one on
 * display, or one that navigation reaches. A context without a dimension group,
 * as a static volume or a stack, takes the reference as if it had none, as
 * the legacy viewports of 5.x did: the volume viewport checked the
 * dimension group only on a dynamic volume.
 */
function isDimensionGroupCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  const hasDimensionGroupRestriction =
    typeof viewRef.dimensionGroupNumber !== 'undefined';
  const dimensionGroupNumber = toPositiveInteger(viewRef.dimensionGroupNumber);

  if (
    !hasDimensionGroupRestriction ||
    typeof context.dimensionGroupNumber !== 'number'
  ) {
    return true;
  }

  if (!dimensionGroupNumber) {
    return false;
  }

  if (context.dimensionGroupNumber === dimensionGroupNumber) {
    return true;
  }

  // A range of slices is spatial. Only a reference with an explicit
  // end group (for example a video frame range) spans multiple phases.
  const rangeEndDimensionGroupNumber = toPositiveInteger(
    viewRef.multiSliceReference?.dimensionGroupNumber
  );

  if (
    rangeEndDimensionGroupNumber !== undefined &&
    dimensionGroupNumber <= context.dimensionGroupNumber &&
    context.dimensionGroupNumber <= rangeEndDimensionGroupNumber
  ) {
    return true;
  }

  if (!options.withNavigation) {
    return false;
  }

  return (
    typeof context.numDimensionGroups === 'number' &&
    dimensionGroupNumber <= context.numDimensionGroups
  );
}

/**
 * Whether the slice index of a reference is the slice of the view, or one
 * that navigation reaches. The slice index of a reference in another plane
 * (its view plane normal, or the plane of its plane restriction) counts in
 * the slices of that plane, which the view does not have, so it is not a
 * slice of the view: with orientation and navigation such a reference is
 * viewable only by its point (its focal point or the point of its plane
 * restriction), where the view turns and goes, and `setViewReference`
 * moves nothing for one without a point. With orientation alone a planar
 * view does not take it: the slice index of another plane names no slice
 * that a turn about the focal point shows.
 */
function isSliceIndexCompatible(
  viewRef: ViewReference,
  context: ViewReferenceContext,
  options: ReferenceCompatibleOptions
): boolean {
  const sliceIndex = viewRef.sliceIndex as
    | number
    | [number, number]
    | undefined;

  if (sliceIndex === undefined) {
    return true;
  }

  if (
    options.withOrientation &&
    context.viewPlaneNormal &&
    isOfOtherPlane(viewRef, context.viewPlaneNormal) &&
    (options.withNavigation || context.planar)
  ) {
    return (
      Boolean(options.withNavigation) &&
      Boolean(viewRef.cameraFocalPoint ?? viewRef.planeRestriction?.point)
    );
  }

  const { currentImageIdIndex } = context;

  if (Array.isArray(sliceIndex)) {
    if (typeof currentImageIdIndex === 'number') {
      return (
        sliceIndex[0] <= currentImageIdIndex &&
        currentImageIdIndex <= sliceIndex[1]
      );
    }

    return false;
  }

  if (!Number.isFinite(sliceIndex)) {
    return false;
  }

  if (currentImageIdIndex === sliceIndex) {
    return true;
  }

  const rangeEndSliceIndex = getRangeEndSliceIndex(viewRef);

  if (
    rangeEndSliceIndex !== undefined &&
    typeof currentImageIdIndex === 'number' &&
    sliceIndex <= currentImageIdIndex &&
    currentImageIdIndex <= rangeEndSliceIndex
  ) {
    return true;
  }

  // Match applyImageViewReference. An index between two images cannot
  // select either one. A named image or a point already took precedence.
  if (
    !options.withNavigation ||
    (context.sliceIndexIsImageIndex && !Number.isInteger(sliceIndex))
  ) {
    return false;
  }

  if (typeof context.numberOfSlices === 'number') {
    return sliceIndex >= 0 && sliceIndex < context.numberOfSlices;
  }

  return isIndexInImageRange(sliceIndex, context.imageIds);
}

/**
 * The 0-based last slice of a reference over a range of slices: the slice
 * index of its `multiSliceReference`, when it comes after the first slice.
 */
function getRangeEndSliceIndex(viewRef: ViewReference): number | undefined {
  const rangeEndSliceIndex = viewRef.multiSliceReference?.sliceIndex;

  if (
    typeof viewRef.sliceIndex !== 'number' ||
    typeof rangeEndSliceIndex !== 'number' ||
    rangeEndSliceIndex <= viewRef.sliceIndex
  ) {
    return;
  }

  return rangeEndSliceIndex;
}

function getReferencedImageURIs(viewRef: ViewReference): string[] {
  return uniqueStrings([
    viewRef.referencedImageURI,
    ...(viewRef.referencedImageId
      ? getImageIdCompatibleURIs(viewRef.referencedImageId)
      : []),
  ]);
}

// Cache the compatible URIs for a given imageId. imageId -> URI is a pure,
// stable mapping, so memoizing it avoids re-parsing the same strings on every
// reference-compatibility check (these run once per labelmap image while
// resolving stack segmentation references).
const imageIdCompatibleURIsCache = new Map<string, string[]>();

// Cache the per-imageId URI entries for a given imageIds array, keyed on the
// array reference. Reference compatibility is evaluated once per labelmap image
// when resolving stack segmentation references, so without this the full
// imageId -> URI mapping is rebuilt O(labelmapImages x stackImages) times per
// scroll/brush stroke. The imageIds array is replaced (not mutated) when the
// dataset changes, so reference identity is a safe, self-invalidating key.
const imageIdsURIEntriesCache = new WeakMap<string[], string[][]>();

function getImageIdsURIEntries(imageIds: string[]): string[][] {
  let entries = imageIdsURIEntriesCache.get(imageIds);

  if (!entries) {
    // A dimension group can miss the image of a slice.
    entries = Array.from(imageIds, (imageId) =>
      imageId ? getImageIdCompatibleURIs(imageId) : []
    );
    imageIdsURIEntriesCache.set(imageIds, entries);
  }

  return entries;
}

/**
 * The index of the image URIs of a context: each URI to the first slice
 * whose image has it. It is made on the first lookup of a context and kept
 * with the context object. The viewports make their contexts anew for each
 * check (`getReferenceViewableCheck`), so an index lives as long as the facts
 * of the view that it was made from, and a check of the next view makes its
 * own.
 */
const contextImageURIIndexes = new WeakMap<
  ViewReferenceContext,
  Map<string, number>
>();

function getContextImageURIIndex(
  context: ViewReferenceContext
): Map<string, number> {
  let index = contextImageURIIndexes.get(context);

  if (!index) {
    index = new Map();

    const imageURIEntries = context.imageIds?.length
      ? getImageIdsURIEntries(context.imageIds)
      : [];

    imageURIEntries.forEach((imageURIEntry, sliceIndex) => {
      imageURIEntry.forEach((imageURI) => {
        if (!index.has(imageURI)) {
          index.set(imageURI, sliceIndex);
        }
      });
    });
    contextImageURIIndexes.set(context, index);
  }

  return index;
}

/**
 * The first slice of a context whose image has one of the image URIs, or -1
 * when none has: a lookup in the index of the context, at the cost of a
 * comparison for each URI and not of a pass over the images.
 */
function getImageIndexOfURIs(
  context: ViewReferenceContext,
  imageURIs: string[]
): number {
  if (!imageURIs.length) {
    return -1;
  }

  const index = getContextImageURIIndex(context);
  let firstSliceIndex = -1;

  imageURIs.forEach((imageURI) => {
    const sliceIndex = index.get(imageURI);

    if (
      sliceIndex !== undefined &&
      (firstSliceIndex === -1 || sliceIndex < firstSliceIndex)
    ) {
      firstSliceIndex = sliceIndex;
    }
  });

  return firstSliceIndex;
}

function getImageIdCompatibleURIs(imageId: string): string[] {
  let uris = imageIdCompatibleURIsCache.get(imageId);

  if (!uris) {
    uris = uniqueStrings([imageIdToURI(imageId), getLegacyImageIdURI(imageId)]);
    imageIdCompatibleURIsCache.set(imageId, uris);
  }

  return uris;
}

function getLegacyImageIdURI(imageId: string): string {
  const colonIndex = imageId.indexOf(':');

  return colonIndex === -1 ? imageId : imageId.substring(colonIndex + 1);
}

function imageURIEntryMatches(
  imageURIEntry: string[] | undefined,
  referencedImageURIs: string[]
): boolean {
  return Boolean(
    imageURIEntry?.some((imageURI) => referencedImageURIs.includes(imageURI))
  );
}

function getContextDisplaySetIds(context: ViewReferenceContext): string[] {
  return uniqueStrings([
    context.displaySetId,
    ...(context.displaySetIds || []),
  ]);
}

function getContextVolumeIds(context: ViewReferenceContext): string[] {
  return uniqueStrings([context.volumeId, ...(context.volumeIds || [])]);
}

function isIndexInImageRange(index: number, imageIds?: string[]): boolean {
  if (!imageIds?.length) {
    return true;
  }

  return index >= 0 && index < imageIds.length;
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return Array.from(
    new Set(
      values.filter((value): value is string => typeof value === 'string')
    )
  );
}

function toPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return;
  }

  return value;
}

/**
 * Whether an overlay image, as a labelmap image, lies on the image shown, as
 * the legacy stack viewport matches images for `asOverlay`: the same
 * orientation, position, rows and columns in the image plane module, or the
 * same rows and columns when either image has no orientation.
 */
export function isImageOnOverlayGeometry(
  currentImageId: string,
  overlayImageId: string
): boolean {
  const overlayPlane = metaData.get(
    MetadataModules.IMAGE_PLANE,
    overlayImageId
  );
  const currentPlane = metaData.get(
    MetadataModules.IMAGE_PLANE,
    currentImageId
  );

  if (!overlayPlane || !currentPlane) {
    return false;
  }

  const sameSize =
    overlayPlane.rows === currentPlane.rows &&
    overlayPlane.columns === currentPlane.columns;

  if (
    !overlayPlane.imageOrientationPatient ||
    !currentPlane.imageOrientationPatient
  ) {
    return sameSize;
  }

  return (
    isEqual(
      overlayPlane.imageOrientationPatient,
      currentPlane.imageOrientationPatient
    ) &&
    Boolean(
      overlayPlane.imagePositionPatient && currentPlane.imagePositionPatient
    ) &&
    isEqual(
      overlayPlane.imagePositionPatient,
      currentPlane.imagePositionPatient
    ) &&
    sameSize
  );
}

/**
 * The half slice of an image of a stack on each side of its plane, in
 * millimetres along the normal of its image data: `above` on the side that
 * the normal points to, `below` on the other side.
 */
export type StackImageHalfSlices = {
  below: number;
  above: number;
};

/**
 * The cosine above which the plane of a neighbour image counts as parallel
 * to the image on display, as the stack takes a reference with a plane.
 */
const NEIGHBOUR_PARALLEL_COSINE = 0.99;

/**
 * The half slice of the image on display of a stack, as a volume has half
 * its slice spacing: on each side of the plane of the image, half the
 * distance along its normal to the image next to it in the stack on that
 * side, so that a point belongs to the image of the stack nearest to it.
 * Beyond the first or the last image of the stack, half the distance to its
 * one neighbour.
 *
 * The neighbours are the images before and after it in the stack, each with
 * a position and an orientation in its image plane metadata, in a plane
 * parallel to the image on display and not on it. Without such a neighbour
 * (a stack of one image, positions unknown, planes not parallel, frames of
 * one position), half the spacing between slices of the image on display,
 * or else half its slice thickness; without either, half the spacing of the
 * image data along its normal (0.0005 mm), as on 5.x.
 */
export function getStackImageHalfSlices(
  imageIds: string[],
  imageIdIndex: number,
  imageData: Pick<CPUIImageData, 'spacing' | 'direction'>
): StackImageHalfSlices {
  const { spacing, direction } = imageData;
  const normal = direction.slice(6, 9) as Point3;
  const position = getImagePositionAlongNormal(imageIds[imageIdIndex], normal);
  const distances =
    position === undefined
      ? []
      : [imageIds[imageIdIndex - 1], imageIds[imageIdIndex + 1]]
          .map((imageId) => getImagePositionAlongNormal(imageId, normal))
          .filter((neighbour) => neighbour !== undefined)
          .map((neighbour) => neighbour - position)
          .filter((distance) => Math.abs(distance) > EPSILON);

  if (!distances.length) {
    const halfSlice =
      getImageSliceSpacingFromMetadata(imageIds[imageIdIndex]) / 2 ||
      getSpacingInNormalDirection(
        { direction: direction as unknown as mat3, spacing },
        normal
      ) / 2;

    return { below: halfSlice, above: halfSlice };
  }

  const above = Math.min(...distances.filter((distance) => distance > 0));
  const below = Math.min(
    ...distances.filter((distance) => distance < 0).map((distance) => -distance)
  );
  const nearest = Math.min(above, below);

  return {
    below: (Number.isFinite(below) ? below : nearest) / 2,
    above: (Number.isFinite(above) ? above : nearest) / 2,
  };
}

/**
 * The position of the plane of an image along a normal (the dot product of
 * its image position with the normal), when its image plane metadata has a
 * position and an orientation parallel to the normal.
 */
function getImagePositionAlongNormal(
  imageId: string | undefined,
  normal: Point3
): number | undefined {
  const plane = imageId
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageId)
    : undefined;
  const { rowCosines, columnCosines, imagePositionPatient } = plane || {};

  if (
    rowCosines?.length !== 3 ||
    columnCosines?.length !== 3 ||
    imagePositionPatient?.length !== 3
  ) {
    return;
  }

  const frame = getImageFrame(plane);
  const imageNormal = vec3.cross(
    vec3.create(),
    frame.rowCosines,
    frame.columnCosines
  );

  if (
    Math.abs(vec3.dot(imageNormal, normal as unknown as vec3)) <
    NEIGHBOUR_PARALLEL_COSINE
  ) {
    return;
  }

  return vec3.dot(frame.origin, normal as unknown as vec3);
}

/**
 * The spacing between slices of an image as its image plane metadata gives
 * it, or else its slice thickness; 0 without either.
 */
function getImageSliceSpacingFromMetadata(imageId: string | undefined): number {
  const plane = imageId
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageId)
    : undefined;
  const spacing = Number(plane?.spacingBetweenSlices || plane?.sliceThickness);

  return Number.isFinite(spacing) && spacing > 0 ? spacing : 0;
}

/**
 * Whether an image has a place of its own in the world: its image plane
 * metadata gives a position and an orientation, and not the default values
 * that a loader fills in for an image without them (`usingDefaultValues`),
 * as for an ultrasound or a photograph, nor values that cannot be used.
 */
export function hasImagePosition(imageId: string | undefined): boolean {
  const plane = imageId
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageId)
    : undefined;

  return Boolean(
    plane &&
      !plane.usingDefaultValues &&
      !hasUnusableFrame(plane) &&
      plane.imagePositionPatient?.length === 3 &&
      ((plane.rowCosines?.length === 3 && plane.columnCosines?.length === 3) ||
        plane.imageOrientationPatient?.length === 6)
  );
}

/**
 * Whether the image before or the image after an image of a stack lies at
 * its position along a normal, as the frames of a cine at one position do:
 * then the position of the image does not tell it from that neighbour.
 */
export function hasNeighbourImageAtSamePosition(
  imageIds: string[],
  imageIdIndex: number,
  normal: Point3
): boolean {
  const position = getImagePositionAlongNormal(imageIds[imageIdIndex], normal);

  if (position === undefined) {
    return false;
  }

  return [imageIds[imageIdIndex - 1], imageIds[imageIdIndex + 1]].some(
    (imageId) => {
      const neighbour = getImagePositionAlongNormal(imageId, normal);

      return (
        neighbour !== undefined && Math.abs(neighbour - position) <= EPSILON
      );
    }
  );
}
