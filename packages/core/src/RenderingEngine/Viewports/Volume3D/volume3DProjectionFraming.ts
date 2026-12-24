import type { ICamera } from '../../../types';
import type { ViewFramingSelector } from '../../../types/IViewport';
import type { ProjectionWriteOptions } from '../ViewportProjectionTypes';
import {
  cloneVolume3DCamera,
  rollVolume3DCamera,
  withPositionOfDirection,
  withVolume3DProjectionZoomPan,
} from './volume3DProjectionCamera';
import type {
  Volume3DProjectionFraming,
  Volume3DProjectionSnapshot,
} from './Volume3DProjectionTypes';
import type { Volume3DCamera } from './VolumeViewport3DTypes';

function hasOwn<T extends object, K extends PropertyKey>(
  obj: T,
  key: K
): obj is T & Record<K, unknown> {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** The fields of a camera that a raw camera patch can set. */
const CAMERA_PATCH_KEYS = [
  'focalPoint',
  'parallelProjection',
  'parallelScale',
  'viewAngle',
  'viewPlaneNormal',
  'viewUp',
] as const;

/**
 * The keys of a 3D framing that a selector can name. A 3D viewport has no
 * flips and no display area.
 */
const FRAMING_KEYS = [
  'camera',
  'pan',
  'position',
  'rotation',
  'scale',
  'worldPan',
  'zoom',
] as const;

type Volume3DFramingSelector = ViewFramingSelector &
  Partial<Record<(typeof FRAMING_KEYS)[number], boolean>>;

/**
 * A copy of a camera without its dimension group. The phase of a dynamic
 * volume belongs to each viewport, so a framing does not carry it.
 */
function withoutDimensionGroup<T extends Partial<Volume3DCamera>>(
  camera: T
): T {
  const portable = { ...camera };

  delete portable.dimensionGroupNumber;

  return portable;
}

/**
 * The camera fields of a framing patch: its `camera`, or else the fields of
 * a camera that the patch has itself, as a raw camera patch. The `position`
 * of a framing is a projection position and its `scale` a projection scale,
 * which the reader gives and the writer does not apply, so a framing that was
 * read without its camera keeps the direction; a `position` that is a point
 * is the position of the camera. The dimension group of a `camera` is not
 * taken: the viewport keeps its own phase.
 */
function getCameraPatch(
  framing: Partial<Volume3DProjectionFraming>
): Partial<Volume3DCamera> {
  if (hasOwn(framing, 'camera')) {
    return withoutDimensionGroup(framing.camera ?? {});
  }

  const cameraPatch: Partial<Volume3DCamera> = {};
  const raw = framing as Record<string, unknown>;

  for (const key of CAMERA_PATCH_KEYS) {
    if (raw[key] !== undefined) {
      (cameraPatch as Record<string, unknown>)[key] = raw[key];
    }
  }

  if (Array.isArray(raw.position)) {
    cameraPatch.position = raw.position as Volume3DCamera['position'];
  }

  return cameraPatch;
}

/**
 * Converts a Volume3D projection snapshot to the framing of a 3D
 * viewport: the camera, and the zoom and the pan against the fit when the
 * viewport shows something to fit. The pan is in canvas pixels at zoom 1, as
 * on the planar viewport. The camera has no dimension group. With a
 * selector, only the selected keys that have a value come back.
 */
export function getVolume3DProjectionFraming(
  snapshot: Volume3DProjectionSnapshot,
  selector?: Volume3DFramingSelector
): Volume3DProjectionFraming {
  const { canvasPan, zoom, camera, ...metrics } = snapshot.metrics;
  const framing: Volume3DProjectionFraming = {
    ...metrics,
    camera: withoutDimensionGroup(
      cloneVolume3DCamera(camera)
    ) as Volume3DCamera & ICamera,
    pan:
      canvasPan && zoom
        ? [canvasPan[0] / zoom, canvasPan[1] / zoom]
        : undefined,
    zoom,
  };

  if (!selector) {
    return framing;
  }

  const selected: Partial<Volume3DProjectionFraming> = {};

  for (const key of FRAMING_KEYS) {
    if (selector[key] && framing[key] !== undefined) {
      Object.assign(selected, { [key]: framing[key] });
    }
  }

  return selected as Volume3DProjectionFraming;
}

/**
 * Applies a framing patch to the camera of the snapshot and returns the
 * view state. A patch with a `camera` applies that camera, and then its
 * `zoom` and its `pan` against the fit of the viewport for the direction of
 * that camera, so a framing that was read comes back as it was, and on a
 * viewport of another size gives the same zoom against its fit and, by its
 * `worldPan`, the same world point at the centre of the canvas. A `worldPan`
 * is taken in place of `pan`. A
 * patch without one applies its camera fields, then its `rotation`, then its
 * `zoom` and its `pan` against the fit, see `Volume3DProjectionFraming`. A
 * camera that names a view plane normal and no position turns about its focal
 * point (`withPositionOfDirection`). The rotation
 * is absolute, as on the legacy 3D viewport: the view up turns about the view
 * plane normal until the rotation of the snapshot, measured from the view up
 * of the orientation of the viewport options, is the one asked for. A zoom
 * without a pan keeps the world point of `options.anchorCanvas` under that
 * canvas point. A zoom and a pan do nothing when the viewport shows nothing
 * to fit. The view state keeps the dimension group of the snapshot: a phase
 * changes only through `setViewState({ dimensionGroupNumber })`.
 */
export function withVolume3DProjectionFraming(
  snapshot: Volume3DProjectionSnapshot,
  framing: Partial<Volume3DProjectionFraming>,
  options: ProjectionWriteOptions = {}
): Volume3DCamera {
  const cameraPatch = withPositionOfDirection(
    snapshot.metrics.camera,
    getCameraPatch(framing)
  );
  const patchedCamera = cloneVolume3DCamera({
    ...snapshot.metrics.camera,
    ...cameraPatch,
  } as Volume3DCamera);
  const rotation =
    !hasOwn(framing, 'camera') && typeof framing.rotation === 'number'
      ? framing.rotation
      : undefined;
  const camera =
    rotation === undefined
      ? patchedCamera
      : rollVolume3DCamera(
          patchedCamera,
          rotation - (snapshot.metrics.rotation ?? 0)
        );
  const zoom = hasOwn(framing, 'zoom') ? framing.zoom : undefined;
  const pan = hasOwn(framing, 'pan') ? framing.pan : undefined;
  const worldPan = hasOwn(framing, 'worldPan') ? framing.worldPan : undefined;
  const fit = cameraPatch.viewPlaneNormal
    ? (snapshot.resolvedView?.getFitFor?.(camera) ?? snapshot.fit)
    : snapshot.fit;

  if (!fit || (zoom === undefined && !pan && !worldPan)) {
    return camera;
  }

  return {
    ...camera,
    ...withVolume3DProjectionZoomPan(
      camera,
      fit,
      { width: snapshot.canvasWidth, height: snapshot.canvasHeight },
      { zoom, pan, worldPan, anchorCanvas: options.anchorCanvas }
    ),
  };
}
