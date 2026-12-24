/**
 * planarViewReference -- Spatial reference queries for cross-viewport
 * synchronization and navigation.
 *
 * These functions let external consumers (tools, synchronizers, navigation
 * controllers) ask questions about the planar viewport's current spatial
 * state without reaching into internal rendering details:
 *
 *   - "Which imageId is currently displayed?" (`getPlanarReferencedImageId`)
 *   - "What is the full ViewReference for this viewport?" (`getPlanarViewReference`)
 *   - "What is the stable identifier for this view?" (`getPlanarViewReferenceId`)
 *   - "Can this viewport display a given plane?" (`isPlanarPlaneViewable`)
 *
 * All functions accept the current PlanarViewState, the active PlanarRendering,
 * and a PlanarViewportRenderContext so they can reconstruct the render camera
 * on demand via `getPlanarResolvedICameraForReference`.
 */
import { vec3 } from 'gl-matrix';
import * as metaData from '../../../metaData';
import { PlanarRenderModeId } from './planarRenderModeIds';
import { isVolumeRenderMode } from '../../helpers/renderBackendRegistry';
import type {
  IImageVolume,
  Point3,
  ReferenceCompatibleOptions,
  ViewReference,
  ViewReferenceSpecifier,
} from '../../../types';
import { EPSILON } from '../../../constants';
import type { PlaneRestriction } from '../../../types/IViewport';
import getClosestImageId from '../../../utilities/getClosestImageId';
import { acquisitionNormal } from '../../../utilities/isAcquisitionPlaneNormal';
import imageIdToURI from '../../../utilities/imageIdToURI';
import isEqual from '../../../utilities/isEqual';
import getVolumeViewReferenceId from '../../../utilities/getVolumeViewReferenceId';
import { updatePlaneRestriction } from '../../../utilities/updatePlaneRestriction';
import { getDimensionGroupReferenceContext } from '../viewReferenceCompatibility';
import type {
  PlanarViewState,
  PlanarPayload,
  PlanarViewportRenderContext,
} from './PlanarViewportTypes';
import { resolvePlanarViewportView } from './PlanarResolvedView';
import type { PlanarRendering } from './planarRuntimeTypes';
import type { PlanarLayerView } from './planarLayerView';
import {
  getShownDimensionGroupNumber,
  getDimensionGroupVolume,
  getShownSliceImageIds,
} from '../volumeDimensionGroup';
import { getImageDimensionGroup } from '../../../utilities/getViewportDimensionGroup';

/**
 * Returns the imageId that the viewport is currently displaying (or would
 * display at a given `sliceIndex` override).
 *
 * For image-based paths (cpuImage, vtkImage) this is the image that is drawn:
 * while the image of a scroll loads, and after its load failed, the one shown
 * before.
 * For volume paths (cpuVolume, vtkVolume) the computed camera's focalPoint
 * and viewPlaneNormal are used to find the closest imageId in the volume's
 * imageId list (`getClosestImageIdOfVolume`).
 *
 * A layer names the image that it shows on the plane of the source, and none
 * where it has no slice.
 *
 * @param args.viewState - The current semantic PlanarViewState, of a layer as
 * `getLayerViewState` gives it.
 * @param args.layer - What a layer shows, undefined for the source.
 * @param args.data - The loaded PlanarPayload (provides imageIds and volumeId).
 * @param args.rendering - The active render-path state.
 * @param args.renderContext - The viewport render context (provides canvas refs).
 * @param args.viewRefSpecifier - Optional overrides (e.g. a specific sliceIndex).
 * @returns The referenced imageId, or undefined if no rendering is active.
 */
export function getPlanarReferencedImageId(args: {
  viewState: PlanarViewState;
  data?: PlanarPayload;
  frameOfReferenceUID?: string;
  rendering?: PlanarRendering;
  renderContext: PlanarViewportRenderContext;
  viewRefSpecifier?: ViewReferenceSpecifier;
  layer?: PlanarLayerView;
}): string | undefined {
  const { rendering, viewRefSpecifier } = args;

  if (!rendering || showsNoSlice(args)) {
    return;
  }

  const volume = args.data?.imageVolume;
  const shownVolume =
    volume &&
    getDimensionGroupVolume(volume, {
      dimensionGroupNumber: getShownDimensionGroupNumber(
        args.viewState,
        volume
      ),
    });
  const imageIds = shownVolume?.imageIds ?? getImageIds(args.data);

  if (!imageIds.length) {
    return;
  }

  if (
    rendering.renderMode === PlanarRenderModeId.CANVAS_FRAME ||
    rendering.renderMode === PlanarRenderModeId.VTK_FRAME
  ) {
    // Not the index of the view state: it is the one asked for last, whose
    // image can still load or have failed.
    const imageIdIndex =
      viewRefSpecifier?.sliceIndex ?? getCurrentSliceIndex(rendering);

    return imageIds[Math.min(Math.max(0, imageIdIndex), imageIds.length - 1)];
  }

  const resolvedView = getPlanarResolvedViewForReference({
    viewState: args.viewState,
    data: args.data,
    frameOfReferenceUID: args.frameOfReferenceUID,
    renderContext: args.renderContext,
    rendering,
    sliceIndex: viewRefSpecifier?.sliceIndex,
  })?.toICamera();

  if (!resolvedView?.focalPoint || !resolvedView.viewPlaneNormal) {
    return imageIds[
      Math.min(getCurrentSliceIndex(rendering), imageIds.length - 1)
    ];
  }

  const imageVolume = shownVolume ?? rendering.imageVolume;

  return getClosestImageIdOfVolume(
    imageVolume,
    getShownSliceImageIds(imageVolume, args.viewState),
    resolvedView.focalPoint as Point3,
    resolvedView.viewPlaneNormal as Point3,
    !!args.layer
  );
}

/**
 * The image of a volume closest to a point along the view plane normal, as
 * `getClosestImageId` finds it, without reading the image plane of every
 * image of the volume: the slice of the point in the grid of the volume
 * names an image, and `getClosestImageId` decides among that image and its
 * two neighbours by their image planes, so the images of a series that lie a
 * little off the grid give the same image. The cost does not grow with the
 * number of images. Undefined when the view is not in the plane of the images
 * or no image lies within half a slice of the point.
 *
 * @param isLayer - Whether the volume is a layer that shows a slice there. The
 *   image is the one that the volume holds at that slice then, and not the one
 *   that was acquired nearest to it: the volume of a layer whose slices are
 *   almost even shows its images up to 1 mm beside their places.
 */
function getClosestImageIdOfVolume(
  imageVolume: IImageVolume,
  sliceImageIds: (string | undefined)[],
  worldPos: Point3,
  viewPlaneNormal: Point3,
  isLayer = false
): string | undefined {
  const { dimensions, direction, origin, spacing, imageIds } = imageVolume;

  if (!imageIds?.length || !direction || !origin || !spacing?.[2]) {
    return getClosestImageId(imageVolume, worldPos, viewPlaneNormal);
  }

  const kVector = acquisitionNormal(direction);
  const separation =
    spacing[2] * vec3.dot(kVector, [direction[6], direction[7], direction[8]]);

  if (Math.abs(vec3.dot(kVector, viewPlaneNormal)) < 1 - EPSILON) {
    return;
  }

  const position =
    vec3.dot(vec3.sub(vec3.create(), worldPos, origin), kVector) / separation;
  const slice = Math.round(position);
  const shownImageId =
    isLayer && sliceImageIds.length === dimensions?.[2]
      ? // Halfway between two slices the first one, as `getClosestImageId`.
        sliceImageIds[Math.ceil(position - 0.5)]
      : undefined;

  if (shownImageId) {
    return shownImageId;
  }

  const nearImageIds = [slice - 1, slice, slice + 1]
    .map((index) => sliceImageIds[index])
    .filter(Boolean);

  return getClosestImageId(
    { direction, spacing, imageIds: nearImageIds },
    worldPos,
    viewPlaneNormal,
    { ignoreSpacing: isLayer && !!sliceImageIds[slice] }
  );
}

/**
 * The dimension group facts of a view of a volume, as
 * `getDimensionGroupReferenceContext` gives them for the volume, with the
 * dimension group that the viewport shows (`getShownDimensionGroupNumber`):
 * its own, else that of the volume.
 */
export function getPlanarDimensionGroupReferenceContext(
  viewState: PlanarViewState | undefined,
  imageVolume: IImageVolume | undefined
): ReturnType<typeof getDimensionGroupReferenceContext> {
  const context = getDimensionGroupReferenceContext(imageVolume);

  if (context.dimensionGroupNumber === undefined) {
    return context;
  }

  return {
    ...context,
    dimensionGroupNumber: getShownDimensionGroupNumber(viewState, imageVolume),
  };
}

/**
 * Constructs a full `ViewReference` describing the viewport's current
 * spatial state. This is the primary output consumed by cross-viewport
 * synchronization (e.g. crosshairs, reference lines).
 *
 * The ViewReference includes:
 *   - `FrameOfReferenceUID` -- the DICOM frame of reference.
 *   - `cameraFocalPoint`, `viewPlaneNormal`, `viewUp` -- orientation.
 *   - `sliceIndex` -- current slice position.
 *   - `planeRestriction` -- the plane equation for viewable-plane checks.
 *   - `referencedImageId` / `referencedImageURI` -- for image-level sync.
 *   - `volumeId` -- for volume-level sync (volume paths only).
 *
 * For volume paths, uses `getTargetVolumeSpatialCamera` to compute the
 * camera at a potentially overridden sliceIndex (from viewRefSpecifier).
 *
 * `referencePlaneThickness`, the depth of the slab shown, goes into the
 * plane restriction when it is given, as the thickness that a new annotation
 * takes.
 *
 * On a volume path the referenced image is the image of the slice on display
 * (the slice of `sliceIndex`, whose centre is `cameraFocalPoint`), not of the
 * point of the view state, which can lie between two slices. A slice that
 * lies on no image, as a slice of an oblique view, names no image.
 *
 * The reference of a layer is of the plane of the source, moved onto the slice
 * that the layer shows there. Where the layer has none, it names the plane of
 * the source with no image and no slice index.
 *
 * @returns A ViewReference suitable for `isReferenceViewable` comparisons.
 */
export function getPlanarViewReference(args: {
  viewState: PlanarViewState;
  displaySetId?: string;
  frameOfReferenceUID: string;
  data?: PlanarPayload;
  rendering?: PlanarRendering;
  renderContext: PlanarViewportRenderContext;
  viewRefSpecifier?: ViewReferenceSpecifier;
  referencePlaneThickness?: number;
  layer?: PlanarLayerView;
}): ViewReference {
  const { frameOfReferenceUID, rendering, viewRefSpecifier } = args;
  const { dimensionGroupNumber } = getPlanarDimensionGroupReferenceContext(
    args.viewState,
    args.data?.imageVolume
  );
  const hidesLayer = showsNoSlice(args);
  const sliceIndex =
    viewRefSpecifier?.sliceIndex ??
    (rendering && !hidesLayer ? getCurrentSliceIndex(rendering) : undefined);
  const rangeEndSliceIndex = viewRefSpecifier?.rangeEndSliceIndex;
  const targetCamera = hidesLayer
    ? args.layer.camera
    : onPlaneOfLayer(
        args.layer,
        getPlanarResolvedViewForReference({ ...args, sliceIndex })?.toICamera()
      );
  const viewPlaneNormal = toPoint3(targetCamera?.viewPlaneNormal);
  const referencedImageId = getPlanarReferencedImageId(
    rendering &&
      isVolumeRenderMode(rendering.renderMode) &&
      typeof sliceIndex === 'number'
      ? { ...args, viewRefSpecifier: { ...viewRefSpecifier, sliceIndex } }
      : args
  );
  // The camera of images drawn as they are is that of the image on display:
  // the reference of another slice is placed on the plane of its image, as
  // the camera of a volume moves to the slice.
  const cameraFocalPoint =
    isFrameRenderMode(rendering?.renderMode) &&
    typeof viewRefSpecifier?.sliceIndex === 'number'
      ? onPlaneOfImage(
          toPoint3(targetCamera?.focalPoint),
          viewPlaneNormal,
          referencedImageId
        )
      : toPoint3(targetCamera?.focalPoint);
  const viewUp = toPoint3(targetCamera?.viewUp);
  const inPlaneVector2 =
    viewUp && viewPlaneNormal
      ? toPoint3(
          vec3.cross(
            vec3.create(),
            viewUp as unknown as vec3,
            viewPlaneNormal as unknown as vec3
          ) as Point3
        )
      : undefined;
  const viewReference: ViewReference = {
    FrameOfReferenceUID: frameOfReferenceUID,
    displaySetId: args.displaySetId,
    dimensionGroupNumber,
    cameraFocalPoint,
    viewPlaneNormal,
    viewUp,
    sliceIndex,
    planeRestriction:
      viewPlaneNormal && viewUp && cameraFocalPoint
        ? {
            FrameOfReferenceUID: frameOfReferenceUID,
            point: toPoint3(viewRefSpecifier?.points?.[0]) || cameraFocalPoint,
            inPlaneVector1: viewUp,
            inPlaneVector2,
            ...(args.referencePlaneThickness !== undefined && {
              referencePlaneThickness: args.referencePlaneThickness,
            }),
          }
        : undefined,
  };
  const rangeEndReferencedImageId =
    typeof sliceIndex === 'number' &&
    typeof rangeEndSliceIndex === 'number' &&
    rangeEndSliceIndex > sliceIndex
      ? getPlanarReferencedImageId({
          ...args,
          viewRefSpecifier: {
            ...viewRefSpecifier,
            sliceIndex: rangeEndSliceIndex,
          },
        })
      : undefined;

  // Include the volumeId unless a frame-of-reference reference was explicitly
  // requested (forFrameOfReference === true).  A frame-of-reference reference
  // is not volume specific - it must NOT carry a volumeId so it stays
  // compatible with any view of the same FrameOfReferenceUID - whereas the
  // default (undefined) and forFrameOfReference === false both bind to this
  // volume, as the 5.x volume viewport's getViewReference did.
  if (
    rendering &&
    isVolumeRenderMode(rendering.renderMode) &&
    viewRefSpecifier?.forFrameOfReference !== true
  ) {
    viewReference.volumeId = args.data?.volumeId;
  }

  if (referencedImageId) {
    if (!args.data?.imageVolume && args.data?.imageIds?.length) {
      viewReference.dimensionGroupNumber = getImageDimensionGroup(
        args.data.imageIds,
        referencedImageId
      );
    }
    viewReference.referencedImageId = referencedImageId;
    viewReference.referencedImageURI = imageIdToURI(referencedImageId);
  }

  if (
    rangeEndReferencedImageId &&
    typeof rangeEndSliceIndex === 'number' &&
    typeof sliceIndex === 'number' &&
    rangeEndSliceIndex > sliceIndex
  ) {
    viewReference.multiSliceReference = {
      FrameOfReferenceUID: frameOfReferenceUID,
      referencedImageId: rangeEndReferencedImageId,
      referencedImageURI: imageIdToURI(rangeEndReferencedImageId),
      sliceIndex: rangeEndSliceIndex,
    };
  }

  if (viewRefSpecifier?.points && viewReference.planeRestriction) {
    updatePlaneRestriction(
      viewRefSpecifier.points,
      viewReference,
      viewRefSpecifier
    );
  }

  return viewReference;
}

/**
 * Returns a stable string identifier for the current view. Used for
 * deduplication and caching in synchronization logic.
 *
 * For volume paths: `volume:{volumeId}:normal:{vpn}:slice:{index}`.
 * For image paths: `imageId:{referencedImageId}`.
 *
 * @returns A view reference ID string, or null if no rendering is active.
 */
export function getPlanarViewReferenceId(args: {
  viewState: PlanarViewState;
  frameOfReferenceUID?: string;
  data?: PlanarPayload;
  rendering?: PlanarRendering;
  renderContext: PlanarViewportRenderContext;
  viewRefSpecifier?: ViewReferenceSpecifier;
  layer?: PlanarLayerView;
}): string | null {
  const { rendering, viewRefSpecifier } = args;

  if (!rendering || showsNoSlice(args)) {
    return null;
  }

  if (isVolumeRenderMode(rendering.renderMode)) {
    const resolvedView = getPlanarResolvedViewForReference({
      ...args,
      sliceIndex: viewRefSpecifier?.sliceIndex,
    })?.toICamera();
    const sliceIndex =
      viewRefSpecifier?.sliceIndex ?? getCurrentSliceIndex(rendering);
    const volumeId = args.data?.volumeId;

    if (!volumeId || !resolvedView?.viewPlaneNormal) {
      return null;
    }

    return getVolumeViewReferenceId({
      sliceIndex,
      viewPlaneNormal: resolvedView.viewPlaneNormal as Point3,
      volumeId,
      dimensionGroupNumber: getShownDimensionGroupNumber(
        args.viewState,
        args.data.imageVolume
      ),
    });
  }

  const referencedImageId = getPlanarReferencedImageId(args);

  return referencedImageId ? `imageId:${referencedImageId}` : null;
}

/**
 * The reference that the viewable check of a planar viewport reads.
 *
 * The plane restriction of a reference pins the plane of its first slice. A
 * reference over a range of slices (`multiSliceReference`) also shows on the
 * other slices of the range, so its range decides and its plane restriction
 * is left out, as the legacy stack viewport decides by the images of a
 * range. Any other reference is given back as it is.
 */
export function getPlanarReferenceForViewableCheck(
  viewRef: ViewReference
): ViewReference {
  const rangeEnd = viewRef?.multiSliceReference;
  const hasRange =
    rangeEnd &&
    (rangeEnd.referencedImageId ||
      rangeEnd.referencedImageURI ||
      typeof rangeEnd.sliceIndex === 'number');

  if (!hasRange || !viewRef.planeRestriction) {
    return viewRef;
  }

  const { planeRestriction: _planeRestriction, ...reference } = viewRef;

  return reference;
}

/**
 * The reference that a view of the plane of the images checks with
 * navigation for a reference that names an image: that reference without its
 * plane (`viewPlaneNormal` and `planeRestriction`). Each image shows in its
 * own plane, so the images of a series in several orientations take an image
 * of another orientation, as the legacy stack viewport did. Undefined for a
 * reference that names no image or no plane.
 */
export function getPlanarImageReferenceForStack(
  viewRef: ViewReference
): ViewReference | undefined {
  if (
    (!viewRef?.referencedImageId && !viewRef?.referencedImageURI) ||
    (!viewRef.viewPlaneNormal && !viewRef.planeRestriction)
  ) {
    return;
  }

  const {
    viewPlaneNormal: _viewPlaneNormal,
    planeRestriction: _planeRestriction,
    ...reference
  } = viewRef;

  return reference;
}

/**
 * Whether a reference places itself on a slice by its focal point alone, or
 * not at all: it names no image (by its id or its URI), no slice index, no
 * range of slices and no plane restriction. It may name a frame of
 * reference, a display set, a volume and a plane, as a 3D point annotation
 * or the reference of a cursor. Such a reference is viewable on the slice
 * that holds its point, and with navigation on every slice of its plane.
 */
export function locatesOnlyByPoint(viewRef: ViewReference): boolean {
  return Boolean(
    viewRef &&
      !viewRef.referencedImageId &&
      !viewRef.referencedImageURI &&
      viewRef.sliceIndex === undefined &&
      !viewRef.multiSliceReference &&
      !viewRef.planeRestriction
  );
}

/**
 * Whether a reference has a point, a direction or a slice index that is not
 * a finite number, as the focal point of NaN that the centre of an empty
 * segment gives. A planar viewport cannot take such a reference: it is not
 * viewable, and `setViewReference` moves nothing. The legacy volume viewport
 * threw "Incompatible view refs" for it and stayed where it was.
 */
export function hasNonFiniteViewReferenceGeometry(
  viewRef: ViewReference
): boolean {
  if (!viewRef) {
    return false;
  }

  const { planeRestriction } = viewRef;
  const vectors = [
    viewRef.cameraFocalPoint,
    viewRef.viewPlaneNormal,
    viewRef.viewUp,
    planeRestriction?.point,
    planeRestriction?.inPlaneVector1,
    planeRestriction?.inPlaneVector2,
  ];

  return (
    vectors.some(
      (vector) => vector && !Array.from(vector).every(Number.isFinite)
    ) ||
    (viewRef.sliceIndex !== undefined && !Number.isFinite(viewRef.sliceIndex))
  );
}

/**
 * Tests whether a given plane (defined by a PlaneRestriction) is viewable
 * in this viewport's current orientation.
 *
 * The check verifies:
 *   1. Frame of reference matches.
 *   2. The plane's in-plane vectors are perpendicular to this viewport's
 *      viewPlaneNormal (i.e. the plane is parallel to the viewing direction).
 *   3. The plane passes through (or near) the current focal point.
 *
 * The `options.withOrientation` and `options.withNavigation` flags allow
 * early-out at different strictness levels.
 *
 * @returns true if the plane is viewable in this viewport.
 */
export function isPlanarPlaneViewable(args: {
  viewState: PlanarViewState;
  frameOfReferenceUID: string;
  planeRestriction: PlaneRestriction;
  rendering?: PlanarRendering;
  renderContext: PlanarViewportRenderContext;
  options?: ReferenceCompatibleOptions;
}): boolean {
  const { frameOfReferenceUID, options, planeRestriction } = args;

  if (planeRestriction.FrameOfReferenceUID !== frameOfReferenceUID) {
    return false;
  }

  const resolvedView = getPlanarResolvedViewForReference(args)?.toICamera();
  const { focalPoint, viewPlaneNormal } = resolvedView || {};

  if (!focalPoint || !viewPlaneNormal) {
    return false;
  }

  if (options?.withOrientation) {
    return true;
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

  if (options?.withNavigation) {
    return true;
  }

  const { point } = planeRestriction;
  const pointVector = vec3.sub(
    vec3.create(),
    point as unknown as vec3,
    focalPoint as unknown as vec3
  );

  return isEqual(0, vec3.dot(pointVector, viewPlaneNormal as unknown as vec3));
}

/** Whether a reference is of a layer on a place where it has no slice. */
function showsNoSlice({
  layer,
  viewRefSpecifier,
}: {
  layer?: PlanarLayerView;
  viewRefSpecifier?: ViewReferenceSpecifier;
}): boolean {
  return (
    layer?.hasSlice === false && viewRefSpecifier?.sliceIndex === undefined
  );
}

/**
 * The camera of the source, moved along the view onto the slice of a layer. A
 * layer that was acquired in another place has a centre of its own, but shows
 * in the view of the source. The camera itself without a layer.
 */
function onPlaneOfLayer<
  TCamera extends { focalPoint?: Point3; viewPlaneNormal?: Point3 },
>(
  layer: PlanarLayerView | undefined,
  camera: TCamera | undefined
): TCamera | PlanarLayerView['camera'] | undefined {
  if (!layer || !camera?.focalPoint) {
    return camera;
  }

  const { focalPoint, viewPlaneNormal } = layer.camera;
  const distance = vec3.dot(
    vec3.sub(vec3.create(), camera.focalPoint, focalPoint),
    viewPlaneNormal
  );

  return {
    ...layer.camera,
    focalPoint: toPoint3(
      vec3.scaleAndAdd(
        vec3.create(),
        focalPoint,
        viewPlaneNormal,
        distance
      ) as Point3
    ),
  };
}

/** Extracts the current slice index from any PlanarRendering variant. */
function getCurrentSliceIndex(rendering: PlanarRendering): number {
  return rendering.currentImageIdIndex;
}

/** Whether a render mode draws the images as they are (the frame path). */
function isFrameRenderMode(renderMode: string | undefined): boolean {
  return (
    renderMode === PlanarRenderModeId.CANVAS_FRAME ||
    renderMode === PlanarRenderModeId.VTK_FRAME
  );
}

/**
 * A point moved along the view onto the plane of an image; the point itself
 * when the image has no position.
 */
function onPlaneOfImage(
  point: Point3 | undefined,
  viewPlaneNormal: Point3 | undefined,
  imageId: string | undefined
): Point3 | undefined {
  const position = imageId
    ? (metaData.get('imagePlaneModule', imageId)?.imagePositionPatient as
        | Point3
        | undefined)
    : undefined;

  if (!point || !viewPlaneNormal || !position) {
    return point;
  }

  const distance = vec3.dot(
    vec3.subtract(
      vec3.create(),
      position as unknown as vec3,
      point as unknown as vec3
    ),
    viewPlaneNormal as unknown as vec3
  );

  return toPoint3(
    vec3.scaleAndAdd(
      vec3.create(),
      point as unknown as vec3,
      viewPlaneNormal as unknown as vec3,
      distance
    ) as unknown as Point3
  );
}

/** Extracts the imageId list from a PlanarPayload, preferring volume imageIds. */
function getImageIds(payload?: PlanarPayload): string[] {
  return payload?.imageVolume?.imageIds || payload?.imageIds || [];
}

function toPoint3(point: Point3 | undefined): Point3 | undefined {
  if (!point) {
    return;
  }

  return [point[0], point[1], point[2]];
}

/**
 * Resolves the current shared planar camera object for spatial reference
 * queries. This reuses the same construction path as `PlanarViewport`.
 */
function getPlanarResolvedViewForReference(
  args: Parameters<typeof resolvePlanarViewportView>[0]
) {
  return resolvePlanarViewportView(args);
}
