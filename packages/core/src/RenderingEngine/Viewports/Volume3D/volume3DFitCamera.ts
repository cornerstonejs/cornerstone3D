import vtkMath from '@kitware/vtk.js/Common/Core/Math';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import type vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import { vec3 } from 'gl-matrix';
import { MPR_CAMERA_VALUES } from '../../../constants';
import { OrientationAxis } from '../../../enums';
import { getConfiguration } from '../../../init';
import type {
  ActorEntry,
  ICamera,
  IImageVolume,
  Point3,
  ResetCameraOptions,
} from '../../../types';
import { isImageActor } from '../../../utilities/actorCheck';
import getAcquisitionPlaneOrientation from '../../../utilities/getAcquisitionPlaneOrientation';
import { getCubeSizeInView } from '../../../utilities/getPlaneCubeIntersectionDimensions';
import hasNaNValues from '../../../utilities/hasNaNValues';
import isEqual from '../../../utilities/isEqual';
import { getVolumeCenterIJK } from '../../helpers/getVolumeCenterIJK';
import applyVolume3DCamera from './applyVolume3DCamera';
import { getVolumeRendering, type Volume3DBindings } from './volume3DBindings';
import type {
  Volume3DCamera,
  Volume3DRendering,
  Volume3DVtkVolumeAdapterContext,
} from './VolumeViewport3DTypes';

const VOLUME_3D_RADIUS_MULTIPLIER = 10;

/**
 * The view angle in degrees of the fit of a 3D viewport, at a mount and at a
 * reset.
 *
 * @internal
 */
export const VOLUME_3D_FIT_VIEW_ANGLE = 90;

/** The orientation of the viewport options. */
type Volume3DOrientation =
  Volume3DVtkVolumeAdapterContext['viewport']['options']['orientation'];

/**
 * What a fit holds: the bounds, and the image data when these are the bounds
 * of an image cube, which the fit then measures along its own axes.
 *
 * @internal
 */
export type Volume3DFitContent = { imageData?: vtkImageData; bounds: number[] };

/**
 * Opens a 3D viewport on its first volume: the fit of the image cube, seen
 * from the orientation of the options, with their projection.
 *
 * @internal
 */
export function openVolume3DCamera(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'viewport' | 'vtk'>,
  imageVolume: IImageVolume
): void {
  const { imageData } = imageVolume;

  if (!imageData) {
    return;
  }

  const { orientation, parallelProjection } = ctx.viewport.options;

  fitVolume3DCamera(
    ctx,
    { imageData, bounds: imageData.getBounds() },
    {
      ...getOrientationOfCamera(
        ctx.vtk.renderer.getActiveCamera(),
        orientation,
        imageVolume
      ),
      parallelProjection: parallelProjection ?? true,
    }
  );
}

/**
 * Turns the camera to the orientation of the options and fits what the
 * renderer shows, as the legacy 3D viewport did when it was made. A
 * viewport that shows a surface or a prop of a tool before any volume then
 * looks from that side. With nothing visible the fit is the one of an
 * empty scene: ten bounding radii of the box from -1 to 1 away. No
 * orientation, or the acquisition plane, which needs a volume, keeps the
 * camera of vtk.js, as on the legacy viewport.
 *
 * @param ctx - The render context, whose camera turns.
 * @param viewport - What gives the content and the direction of now: members
 *   that a class of the application can override.
 *
 * @internal
 */
export function turnToOrientationOption(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'viewport' | 'vtk'>,
  viewport: { getRenderer(): vtkRenderer; getVtkActiveCamera(): vtkCamera }
): void {
  const { orientation } = ctx.viewport.options;

  if (!orientation || orientation === OrientationAxis.ACQUISITION) {
    return;
  }

  fitVolume3DCamera(
    ctx,
    { bounds: viewport.getRenderer().computeVisiblePropBounds() },
    getOrientationOfCamera(viewport.getVtkActiveCamera(), orientation)
  );
}

/**
 * Fits the camera to every visible prop of the renderer from the direction of
 * now, as the legacy 3D viewport fitted an actor in `setActors` and
 * `resetCamera`.
 *
 * @internal
 */
export function fitVolume3DCameraToProps(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'viewport' | 'vtk'>
): void {
  const { renderer } = ctx.vtk;

  fitVolume3DCamera(
    ctx,
    { bounds: renderer.computeVisiblePropBounds() },
    getOrientationOfCamera(renderer.getActiveCamera())
  );
}

/**
 * Fits the camera to content from the direction that it has now, as the
 * legacy viewports reset it: with `resetZoom: false` the parallel scale
 * stays, and with `resetPan: false` or `resetToCenter: false` the focal point
 * is the one of `getResetFocalPoint`.
 *
 * @internal
 */
export function resetVolume3DCamera(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'viewport' | 'vtk'>,
  content: Volume3DFitContent,
  camera: Volume3DCamera & ICamera,
  {
    resetPan = true,
    resetZoom = true,
    resetToCenter = true,
  }: ResetCameraOptions
): void {
  const fit = getVolume3DFitCamera(
    ctx,
    content,
    camera.viewPlaneNormal,
    camera.viewUp
  );
  const focalPoint = getResetFocalPoint(fit.focalPoint, camera, {
    resetPan,
    resetToCenter,
  });
  const position = vec3.add(
    vec3.create(),
    focalPoint,
    vec3.subtract(vec3.create(), fit.position, fit.focalPoint)
  ) as Point3;

  applyVolume3DCamera(ctx, {
    parallelScale: resetZoom ? fit.parallelScale : camera.parallelScale,
    focalPoint,
    position,
    viewAngle: VOLUME_3D_FIT_VIEW_ANGLE,
    viewUp: fit.viewUpToUse,
  });
  setVolume3DPhysicalCamera(ctx, fit.radius, focalPoint);
}

/**
 * What a reset fits: the image cube of the volume of the default actor
 * when that actor is a volume, else the bounds of every visible prop. A
 * visible geometry display set that reaches outside the image cube is
 * content too: the fit is then the bounds of the cube and of the geometry.
 *
 * @param renderer - The renderer of the viewport.
 * @param bindings - The display sets that the viewport shows.
 * @param defaultActor - What `getDefaultActor` of the viewport gives. A class
 *   of the application can give an actor that no display set has.
 */
export function getVolume3DFitContent(
  renderer: vtkRenderer,
  bindings: Volume3DBindings,
  defaultActor: ActorEntry | undefined
): Volume3DFitContent {
  const imageData = getImageDataOfActor(bindings, defaultActor);

  if (!imageData) {
    return { bounds: renderer.computeVisiblePropBounds() };
  }

  const imageBounds = imageData.getBounds();
  const bounds = getBoundsWithGeometry(bindings, imageBounds);

  return isEqual(bounds, imageBounds) ? { imageData, bounds } : { bounds };
}

/**
 * The camera that fits content in the canvas, as the legacy viewports fit it
 * in `resetCamera`. The extent of the content along the view up and the view
 * right fills the canvas at the size that the rendering engine draws the
 * viewport at (`renderedSize`), and the camera stands ten bounding radii away along
 * the view plane normal. With image data the extent is that of the image cube
 * and the focal point is its centre voxel. Without image data the extent and
 * the centre are those of the bounds. Content without an extent in the view, a
 * line that is seen from its end, is fitted by its radius.
 *
 * @internal
 */
export function getVolume3DFitCamera(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'viewport' | 'vtk'>,
  content: Volume3DFitContent,
  viewPlaneNormal: Point3,
  viewUp: Point3
): {
  focalPoint: Point3;
  parallelScale: number;
  position: Point3;
  radius: number;
  viewUpToUse: Point3;
} {
  const { imageData, bounds } = content;
  const focalPoint = [
    (bounds[0] + bounds[1]) / 2,
    (bounds[2] + bounds[3]) / 2,
    (bounds[4] + bounds[5]) / 2,
  ] as Point3;

  if (imageData) {
    const middleIJK = getVolumeCenterIJK(
      imageData.getDimensions(),
      imageData.getDirection(),
      viewPlaneNormal
    ) as Point3;

    imageData.indexToWorld(middleIJK, focalPoint);
  }

  const { widthWorld, heightWorld } = imageData
    ? getCubeSizeInView(imageData, viewPlaneNormal, viewUp)
    : getBoundsSizeInView(bounds, viewPlaneNormal, viewUp);

  const { renderedSize } = ctx.viewport;
  const canvasWidth =
    renderedSize?.width ||
    ctx.vtk.canvas.width ||
    ctx.viewport.element.clientWidth ||
    1;
  const canvasHeight =
    renderedSize?.height ||
    ctx.vtk.canvas.height ||
    ctx.viewport.element.clientHeight ||
    1;
  const boundsAspectRatio = widthWorld / heightWorld;
  const canvasAspectRatio = canvasWidth / canvasHeight;
  const scaleFactor = boundsAspectRatio / canvasAspectRatio;
  const insetImageMultiplier = getConfiguration().rendering?.useLegacyCameraFOV
    ? 1.1
    : 1;
  // A flat surface that is seen from its edge has a width and no height, and
  // so no aspect ratio. A line that is seen from its end has neither.
  const heightWithoutRatio =
    widthWorld / canvasAspectRatio || 2 * getBoundsRadius(bounds);
  const parallelScale = !heightWorld
    ? (insetImageMultiplier * heightWithoutRatio) / 2
    : scaleFactor < 1
      ? (insetImageMultiplier * heightWorld) / 2
      : (insetImageMultiplier * heightWorld * scaleFactor) / 2;
  const radius = getBoundsRadius(bounds) * VOLUME_3D_RADIUS_MULTIPLIER;
  const distance = insetImageMultiplier * radius;
  const viewUpToUse =
    Math.abs(vtkMath.dot(viewUp, viewPlaneNormal)) > 0.999
      ? ([-viewUp[2], viewUp[0], viewUp[1]] as Point3)
      : viewUp;
  const position = [
    focalPoint[0] + distance * viewPlaneNormal[0],
    focalPoint[1] + distance * viewPlaneNormal[1],
    focalPoint[2] + distance * viewPlaneNormal[2],
  ] as Point3;

  return { focalPoint, parallelScale, position, radius, viewUpToUse };
}

/**
 * The view plane normal and the view up of an orientation of the viewport
 * options: a named axis, a reformat axis, the acquisition plane of the volume
 * or orientation vectors. The fallback vectors answer when there is no
 * orientation or it names none of these.
 *
 * @internal
 */
export function getOrientationVectors(args: {
  fallbackViewPlaneNormal: Point3;
  fallbackViewUp: Point3;
  imageVolume?: IImageVolume;
  orientation: Volume3DOrientation;
}): Pick<Volume3DCamera, 'viewPlaneNormal' | 'viewUp'> {
  const { fallbackViewPlaneNormal, fallbackViewUp, imageVolume, orientation } =
    args;

  if (!orientation) {
    return {
      viewPlaneNormal: fallbackViewPlaneNormal,
      viewUp: fallbackViewUp,
    };
  }

  if (typeof orientation === 'object' && orientation.viewPlaneNormal) {
    return {
      viewPlaneNormal: [...orientation.viewPlaneNormal] as Point3,
      viewUp: orientation.viewUp
        ? ([...orientation.viewUp] as Point3)
        : fallbackViewUp,
    };
  }

  if (orientation === OrientationAxis.ACQUISITION) {
    if (!imageVolume) {
      return {
        viewPlaneNormal: fallbackViewPlaneNormal,
        viewUp: fallbackViewUp,
      };
    }

    const { viewPlaneNormal, viewUp } =
      getAcquisitionPlaneOrientation(imageVolume);
    return { viewPlaneNormal, viewUp: viewUp ?? fallbackViewUp };
  }

  const cameraValues =
    orientation === OrientationAxis.AXIAL_REFORMAT
      ? MPR_CAMERA_VALUES.axial
      : orientation === OrientationAxis.SAGITTAL_REFORMAT
        ? MPR_CAMERA_VALUES.sagittal
        : orientation === OrientationAxis.CORONAL_REFORMAT
          ? MPR_CAMERA_VALUES.coronal
          : typeof orientation === 'string'
            ? MPR_CAMERA_VALUES[orientation]
            : undefined;

  if (!cameraValues) {
    return {
      viewPlaneNormal: fallbackViewPlaneNormal,
      viewUp: fallbackViewUp,
    };
  }

  return {
    viewPlaneNormal: [...cameraValues.viewPlaneNormal] as Point3,
    viewUp: [...cameraValues.viewUp] as Point3,
  };
}

/** The direction of an orientation, else the one of the camera now. */
function getOrientationOfCamera(
  camera: vtkCamera,
  orientation?: Volume3DOrientation,
  imageVolume?: IImageVolume
): Pick<Volume3DCamera, 'viewPlaneNormal' | 'viewUp'> {
  return getOrientationVectors({
    fallbackViewPlaneNormal: camera.getViewPlaneNormal() as Point3,
    fallbackViewUp: camera.getViewUp() as Point3,
    imageVolume,
    orientation,
  });
}

/**
 * Writes the camera that fits content (`getVolume3DFitCamera`) from a
 * direction.
 */
function fitVolume3DCamera(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'viewport' | 'vtk'>,
  content: Volume3DFitContent,
  view: Pick<Volume3DCamera, 'viewPlaneNormal' | 'viewUp'> &
    Partial<Volume3DCamera>
): void {
  const fit = getVolume3DFitCamera(
    ctx,
    content,
    view.viewPlaneNormal,
    view.viewUp
  );

  applyVolume3DCamera(ctx, {
    ...view,
    viewUp: fit.viewUpToUse,
    focalPoint: fit.focalPoint,
    position: fit.position,
    parallelScale: fit.parallelScale,
    viewAngle: VOLUME_3D_FIT_VIEW_ANGLE,
  });
  setVolume3DPhysicalCamera(ctx, fit.radius, fit.focalPoint);
}

/**
 * Sets the physical scale and translation of the vtk.js camera to the radius
 * and the focal point of a fit, as the legacy reset does.
 */
function setVolume3DPhysicalCamera(
  ctx: Pick<Volume3DVtkVolumeAdapterContext, 'vtk'>,
  radius: number,
  focalPoint: Point3
): void {
  const vtkCamera = ctx.vtk.renderer.getActiveCamera() as ReturnType<
    vtkRenderer['getActiveCamera']
  > & {
    setPhysicalScale?(value: number): void;
    setPhysicalTranslation?(x: number, y: number, z: number): void;
  };

  vtkCamera.setPhysicalScale?.(radius);
  vtkCamera.setPhysicalTranslation?.(
    -focalPoint[0],
    -focalPoint[1],
    -focalPoint[2]
  );
}

/**
 * The focal point of a camera reset, as the legacy viewport chooses it: the
 * centre of the content when it resets the pan and the centre; the focal
 * point of the camera when it keeps the pan or both; with `resetToCenter`
 * false and `resetPan` true, the centre moved along the view plane normal
 * onto the plane of the focal point of the camera.
 */
function getResetFocalPoint(
  centeredFocalPoint: Point3,
  camera: Pick<ICamera, 'focalPoint' | 'viewPlaneNormal'>,
  { resetPan, resetToCenter }: { resetPan: boolean; resetToCenter: boolean }
): Point3 {
  if (resetToCenter && resetPan) {
    return centeredFocalPoint;
  }

  if (!resetPan) {
    return hasNaNValues(camera.focalPoint)
      ? centeredFocalPoint
      : camera.focalPoint;
  }

  const distanceAlongNormal = vec3.dot(
    vec3.subtract(vec3.create(), centeredFocalPoint, camera.focalPoint),
    camera.viewPlaneNormal
  );

  return [
    ...vec3.scaleAndAdd(
      vec3.create(),
      centeredFocalPoint,
      camera.viewPlaneNormal,
      -distanceAlongNormal
    ),
  ] as Point3;
}

/** The image data that an actor entry shows, when it is of a volume. */
function getImageDataOfActor(
  bindings: Volume3DBindings,
  actorEntry: ActorEntry | undefined
): vtkImageData | undefined {
  if (!actorEntry || !isImageActor(actorEntry)) {
    return;
  }

  const rendering = Array.from(bindings.values(), getVolumeRendering).find(
    (volumeRendering) => volumeRendering?.actor === actorEntry.actor
  );

  return (
    rendering?.imageVolume?.imageData ??
    (actorEntry.actor as vtkVolume).getMapper()?.getInputData()
  );
}

/**
 * The bounds grown to hold every visible actor of the geometry display
 * sets. A prop that a tool gave to the renderer is not counted.
 */
function getBoundsWithGeometry(
  bindings: Volume3DBindings,
  bounds: number[]
): number[] {
  const grown = [...bounds];

  for (const binding of bindings.values()) {
    const rendering = binding.rendering as Volume3DRendering;

    if (rendering.renderMode !== 'vtkGeometry3d') {
      continue;
    }

    for (const { actor } of rendering.actors) {
      const actorBounds = (actor as vtkActor).getBounds();

      if (
        !(actor as vtkActor).getVisibility() ||
        actorBounds[0] > actorBounds[1]
      ) {
        continue;
      }

      for (let axis = 0; axis < 3; axis++) {
        grown[2 * axis] = Math.min(grown[2 * axis], actorBounds[2 * axis]);
        grown[2 * axis + 1] = Math.max(
          grown[2 * axis + 1],
          actorBounds[2 * axis + 1]
        );
      }
    }
  }

  return grown;
}

/**
 * The width and the height of bounds in the view: their extent along the view
 * right and the view up, as the legacy viewports measure content that is not
 * an image.
 */
function getBoundsSizeInView(
  bounds: number[],
  viewPlaneNormal: Point3,
  viewUp: Point3
): { widthWorld: number; heightWorld: number } {
  const viewRight = vec3.normalize(
    vec3.create(),
    vec3.cross(vec3.create(), viewUp, viewPlaneNormal)
  );
  const viewUpUnit = vec3.normalize(vec3.create(), viewUp);
  const along = { right: [] as number[], up: [] as number[] };

  for (const x of [bounds[0], bounds[1]]) {
    for (const y of [bounds[2], bounds[3]]) {
      for (const z of [bounds[4], bounds[5]]) {
        along.right.push(vec3.dot([x, y, z], viewRight));
        along.up.push(vec3.dot([x, y, z], viewUpUnit));
      }
    }
  }

  return {
    widthWorld: Math.max(...along.right) - Math.min(...along.right),
    heightWorld: Math.max(...along.up) - Math.min(...along.up),
  };
}

function getBoundsRadius(bounds: number[]): number {
  const width = (bounds[1] - bounds[0]) ** 2;
  const height = (bounds[3] - bounds[2]) ** 2;
  const depth = (bounds[5] - bounds[4]) ** 2;

  return Math.sqrt(width + height + depth || 1) * 0.5;
}
