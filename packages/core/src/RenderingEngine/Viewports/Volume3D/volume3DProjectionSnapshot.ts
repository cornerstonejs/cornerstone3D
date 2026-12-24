import { vec3 } from 'gl-matrix';
import { OrientationAxis } from '../../../enums';
import type { ICamera, Point3 } from '../../../types';
import {
  cloneVolume3DCamera,
  getVolume3DProjectionPan,
  getVolume3DProjectionPosition,
  getVolume3DProjectionRotation,
  getVolume3DProjectionScale,
  getVolume3DProjectionWorldPan,
  getVolume3DProjectionZoom,
  getVolume3DRotationReference,
} from './volume3DProjectionCamera';
import {
  VOLUME_3D_FIT_VIEW_ANGLE,
  getOrientationVectors,
  getVolume3DFitCamera,
  type Volume3DFitContent,
} from './volume3DFitCamera';
import {
  VOLUME3D_PROJECTION_ID,
  type Volume3DProjectionFit,
  type Volume3DProjectionRequest,
  type Volume3DProjectionSnapshot,
  type Volume3DProjectionViewport,
} from './Volume3DProjectionTypes';
import type {
  Volume3DCamera,
  Volume3DViewportRenderContext,
} from './VolumeViewport3DTypes';

/** The view up and the view plane normal of the view of rotation 0. */
type ZeroRotationView = Pick<Volume3DCamera, 'viewPlaneNormal' | 'viewUp'>;

/**
 * What the view of rotation 0 needs of a viewport: the orientation of its
 * options. Without one the view is kept by the viewport itself, weakly.
 */
type ZeroRotationViewport = Pick<Volume3DProjectionViewport, 'defaultOptions'>;

/**
 * The view of rotation 0 of each 3D viewport whose options name no
 * orientation or the acquisition plane, where the orientation gives none.
 */
const zeroRotationViews = new WeakMap<object, ZeroRotationView>();

/**
 * Keeps the view of rotation 0 of a 3D viewport: the view up and the view
 * plane normal of its camera after the mount of its first display set, as
 * the legacy viewport kept the view up of its orientation. The view plane
 * normal gives the rotation where the camera looks along that view up.
 *
 * @internal
 */
export function setVolume3DZeroRotationViewUp(
  viewport: object,
  viewUp: Point3,
  viewPlaneNormal?: Point3
): void {
  zeroRotationViews.set(viewport, {
    viewUp: [...viewUp] as Point3,
    viewPlaneNormal: viewPlaneNormal && ([...viewPlaneNormal] as Point3),
  });
}

/**
 * The view of rotation 0 of a 3D viewport: the one of the orientation of its
 * options, or else the one kept at its mount. A viewport without one keeps
 * the view of the camera now, so a rotation is measured from the same view
 * at every later read and write.
 */
function getZeroRotationView(
  viewport: ZeroRotationViewport,
  camera: ZeroRotationView
): ZeroRotationView | undefined {
  const orientation = viewport.defaultOptions?.orientation;

  if (orientation && orientation !== OrientationAxis.ACQUISITION) {
    return getOrientationVectors({
      fallbackViewPlaneNormal: camera.viewPlaneNormal,
      fallbackViewUp: camera.viewUp,
      orientation,
    });
  }

  if (!zeroRotationViews.has(viewport) && camera.viewUp) {
    setVolume3DZeroRotationViewUp(
      viewport,
      camera.viewUp,
      camera.viewPlaneNormal
    );
  }

  return zeroRotationViews.get(viewport);
}

/**
 * The view up of rotation 0 of a 3D viewport for the view plane normal of a
 * camera: the view up that the rotation of the framing is measured from
 * there. The fit of a camera is the fit for this view up, so a turn about
 * the view axis keeps the zoom of the framing. Undefined where the view of
 * rotation 0 gives no direction.
 */
function getVolume3DZeroRotationViewUp(
  viewport: ZeroRotationViewport,
  camera: ZeroRotationView
): Point3 | undefined {
  const zeroRotationView = getZeroRotationView(viewport, camera);

  return getVolume3DRotationReference(
    camera.viewPlaneNormal,
    zeroRotationView?.viewUp,
    zeroRotationView?.viewPlaneNormal
  );
}

/**
 * The fit of the zoom and the pan of the projection service: the fit that
 * `resetViewState` gives for the view plane normal of the direction at
 * rotation 0, with its focal point, its parallel scale, and the distance
 * and the view angle of its camera. A turn about the view axis does not
 * change it, so a rotation keeps the zoom, as on the planar viewport and
 * on the legacy 3D viewport. Undefined when the viewport shows nothing to
 * fit.
 *
 * @param viewport - The viewport, by which its view of rotation 0 is kept.
 * @param ctx - The render context of the viewport.
 * @param content - What the viewport shows, `getVolume3DFitContent`.
 * @param direction - The view plane normal of the fit, and the view up of
 *   rotation 0 where the viewport has no view of rotation 0 to take it
 *   from.
 */
export function getVolume3DProjectionFit(
  viewport: ZeroRotationViewport,
  ctx: Pick<Volume3DViewportRenderContext, 'viewport' | 'vtk'>,
  content: Volume3DFitContent,
  direction: ZeroRotationView
): Volume3DProjectionFit | undefined {
  const { bounds } = content;

  if (bounds[0] > bounds[1] || bounds[2] > bounds[3] || bounds[4] > bounds[5]) {
    return;
  }

  const fit = getVolume3DFitCamera(
    ctx,
    content,
    direction.viewPlaneNormal,
    getVolume3DZeroRotationViewUp(viewport, direction) ?? direction.viewUp
  );

  return {
    focalPoint: fit.focalPoint,
    parallelScale: fit.parallelScale,
    distance: vec3.distance(fit.position, fit.focalPoint),
    viewAngle: VOLUME_3D_FIT_VIEW_ANGLE,
  };
}

/**
 * Builds the capability-based Volume3D projection snapshot for a viewport-like
 * object or explicit 3D camera request.
 */
export function getVolume3DProjectionSnapshot(
  request: Volume3DProjectionRequest
): Volume3DProjectionSnapshot | undefined {
  const { viewport } = request;
  const resolvedView = request.resolvedView ?? viewport.getResolvedView?.();
  const viewState = request.camera ?? viewport.getViewState?.();
  const rendererCamera = resolvedView?.toICamera() ?? viewState;

  if (!rendererCamera) {
    return;
  }

  const camera = cloneVolume3DCamera(
    rendererCamera as Volume3DCamera & ICamera
  );
  const canvasSize = resolvedView?.canvasSize;
  const canvasWidth =
    request.canvasWidth ??
    canvasSize?.width ??
    viewport.canvas?.clientWidth ??
    viewport.element?.clientWidth ??
    1;
  const canvasHeight =
    request.canvasHeight ??
    canvasSize?.height ??
    viewport.canvas?.clientHeight ??
    viewport.element?.clientHeight ??
    1;
  const frameOfReferenceUID =
    request.frameOfReferenceUID ??
    resolvedView?.getFrameOfReferenceUID() ??
    viewport.getFrameOfReferenceUID?.();
  const fit = request.fit ?? resolvedView?.fit;
  const canvasPan = fit
    ? getVolume3DProjectionPan(camera, fit, canvasHeight)
    : undefined;
  const zeroRotationView = getZeroRotationView(viewport, camera);

  return {
    kind: VOLUME3D_PROJECTION_ID,
    adapterId: VOLUME3D_PROJECTION_ID,
    canvasHeight,
    canvasWidth,
    displaySetId: request.displaySetId,
    fit,
    frameOfReferenceUID,
    metrics: {
      camera: cloneVolume3DCamera(camera),
      canvasPan,
      position: getVolume3DProjectionPosition(camera),
      rotation: getVolume3DProjectionRotation(
        camera,
        zeroRotationView?.viewUp,
        zeroRotationView?.viewPlaneNormal
      ),
      scale: getVolume3DProjectionScale({ camera, canvasHeight }),
      worldPan: fit ? getVolume3DProjectionWorldPan(camera, fit) : undefined,
      zoom: fit ? getVolume3DProjectionZoom(camera, fit) : undefined,
    },
    rendererCamera: cloneVolume3DCamera(camera),
    resolvedView,
    spaces: {
      canvas: Boolean(resolvedView),
      renderer: true,
      world: Boolean(resolvedView || camera.focalPoint),
    },
    transforms: resolvedView
      ? {
          canvasToWorld: (point) => resolvedView.canvasToWorld(point),
          worldToCanvas: (point) => resolvedView.worldToCanvas(point),
        }
      : undefined,
    viewState: cloneVolume3DCamera(camera),
    viewportType: viewport.type,
  };
}
