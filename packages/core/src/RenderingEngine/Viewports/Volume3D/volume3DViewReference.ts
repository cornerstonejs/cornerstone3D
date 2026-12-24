import { vec3 } from 'gl-matrix';
import type {
  ICamera,
  IDynamicImageVolume,
  Point3,
  ViewReference,
} from '../../../types';
import {
  getOwnDimensionGroupNumber,
  getShownVolume,
} from '../volumeDimensionGroup';
import {
  getDimensionGroupReferenceContext,
  type ViewReferenceContext,
} from '../viewReferenceCompatibility';
import {
  getVolumePayload,
  type Volume3DBinding,
  type Volume3DBindings,
} from './volume3DBindings';
import { getVolume3DViewUpInPlane } from './volume3DProjectionCamera';
import type { Volume3DCamera } from './VolumeViewport3DTypes';

/**
 * The view reference of a 3D view: the camera, its plane through the focal
 * point, and the volume of the binding with the time point that shows.
 *
 * @param binding - What the reference names, undefined when nothing shows.
 * @param camera - The camera now.
 * @param FrameOfReferenceUID - The frame of reference of the viewport.
 */
export function getVolume3DViewReference(
  binding: Volume3DBinding | undefined,
  camera: Volume3DCamera & ICamera,
  FrameOfReferenceUID: string
): ViewReference {
  const data = getVolumePayload(binding);
  const cameraFocalPoint = camera.focalPoint as Point3 | undefined;
  const viewPlaneNormal = camera.viewPlaneNormal as Point3 | undefined;
  const viewUp = camera.viewUp as Point3 | undefined;
  const viewReference: ViewReference = {
    FrameOfReferenceUID,
    displaySetId: binding?.data.id,
    cameraFocalPoint,
    viewPlaneNormal,
    viewUp,
  };

  if (data) {
    viewReference.volumeId = data.volumeId;
    Object.assign(
      viewReference,
      getDimensionGroupReferenceContext(
        getShownVolume(data.imageVolume, camera)
      )
    );
  }

  if (cameraFocalPoint && viewPlaneNormal && viewUp) {
    viewReference.planeRestriction = {
      FrameOfReferenceUID,
      point: cameraFocalPoint,
      inPlaneVector1: viewUp,
      inPlaneVector2: vec3.cross(
        vec3.create(),
        viewUp as unknown as vec3,
        viewPlaneNormal as unknown as vec3
      ) as Point3,
    };
  }

  return viewReference;
}

/**
 * The camera of a view reference on a 3D viewport, from its camera now: the
 * view plane normal of the reference, or the normal of the in-plane vectors
 * of its plane restriction, with the view up of the reference made normal to
 * it, and the focal point and the position moved along that normal onto the
 * plane of the point of the reference. The distance of the camera stays.
 * Undefined when the reference names neither a normal nor a point.
 */
export function getViewReferenceCamera(
  camera: ICamera,
  viewRef: ViewReference
): Partial<Volume3DCamera> | undefined {
  const { planeRestriction } = viewRef;
  const planeNormal =
    planeRestriction?.inPlaneVector1 && planeRestriction.inPlaneVector2
      ? vec3.cross(
          vec3.create(),
          planeRestriction.inPlaneVector2,
          planeRestriction.inPlaneVector1
        )
      : undefined;
  const referenceNormal =
    viewRef.viewPlaneNormal ??
    (planeNormal && vec3.length(planeNormal) > 0 ? planeNormal : undefined);
  const point = viewRef.cameraFocalPoint ?? planeRestriction?.point;

  if (!referenceNormal && !point) {
    return;
  }

  const viewPlaneNormal = vec3.normalize(
    vec3.create(),
    referenceNormal ?? camera.viewPlaneNormal
  );
  const viewUp = getVolume3DViewUpInPlane(viewPlaneNormal, [
    viewRef.viewUp ?? planeRestriction?.inPlaneVector1,
    camera.viewUp,
  ]);
  const distance = vec3.distance(camera.position, camera.focalPoint);
  const alongNormal = point
    ? vec3.dot(
        vec3.subtract(vec3.create(), point, camera.focalPoint),
        viewPlaneNormal
      )
    : 0;
  const focalPoint = vec3.scaleAndAdd(
    vec3.create(),
    camera.focalPoint,
    viewPlaneNormal,
    alongNormal
  );

  return {
    focalPoint: [...focalPoint] as Point3,
    position: [
      ...vec3.scaleAndAdd(vec3.create(), focalPoint, viewPlaneNormal, distance),
    ] as Point3,
    viewUp,
  };
}

/**
 * The time point of a view reference that a 3D viewport can go to: the one
 * that the reference names, when the volume that shows the time points has
 * it, and the volume that the reference names too. A reference may come from
 * a different pane, so a time point that is not there is ignored, even if a
 * second volume in the fusion has it.
 *
 * @param viewRef - The view reference.
 * @param getDynamicVolume - Gives the volume that shows the time points, or
 *   the one of an id when it is dynamic and on display.
 */
export function getReferencedDimensionGroup(
  viewRef: ViewReference,
  getDynamicVolume: (volumeId?: string) => IDynamicImageVolume | undefined
): number | undefined {
  if (viewRef.dimensionGroupNumber === undefined) {
    return;
  }

  const isOf = (volumeId?: string) =>
    getOwnDimensionGroupNumber(viewRef, getDynamicVolume(volumeId)) !==
    undefined;

  return isOf() && (!viewRef.volumeId || isOf(viewRef.volumeId))
    ? viewRef.dimensionGroupNumber
    : undefined;
}

/**
 * What each display set of a 3D viewport shows, for the question whether a
 * view reference can be shown.
 *
 * @param bindings - The display sets that the viewport shows.
 * @param camera - The camera now, with the time point of the viewport.
 * @param getFrameOfReferenceUID - Gives the frame of reference of the
 *   viewport, for a display set that has none.
 */
export function getVolume3DReferenceContexts(
  bindings: Volume3DBindings,
  camera: Volume3DCamera & ICamera,
  getFrameOfReferenceUID: () => string
): ViewReferenceContext[] {
  const contexts: ViewReferenceContext[] = [];

  for (const [displaySetId, binding] of bindings.entries()) {
    const data = getVolumePayload(binding);
    const volumeId = data?.volumeId;
    const volume = data?.imageVolume as IDynamicImageVolume | undefined;
    const shown = volume && getShownVolume(volume, camera);
    contexts.push({
      getDimensionGroupImageIds:
        volume?.getDimensionGroupImageIds?.bind(volume),
      displaySetId,
      displaySetIds: [binding.data.id],
      frameOfReferenceUID:
        binding.getFrameOfReferenceUID() ?? getFrameOfReferenceUID(),
      imageIds: shown?.imageIds,
      volumeId,
      volumeIds: volumeId ? [volumeId] : undefined,
      cameraFocalPoint: camera.focalPoint as Point3 | undefined,
      viewPlaneNormal: camera.viewPlaneNormal as Point3 | undefined,
      ...(volume && getDimensionGroupReferenceContext(shown)),
    });
  }

  return contexts;
}
