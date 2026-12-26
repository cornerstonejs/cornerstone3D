import { vec3, mat4 } from 'gl-matrix';
import type { Types, PlanarViewport } from '@cornerstonejs/core';
import { getRenderingEngine, metaData, utilities } from '@cornerstonejs/core';
import type { Synchronizer } from '../../store';
import areViewportsCoplanar from './areViewportsCoplanar';
import {
  drawsFromVolume,
  hasNoDisplaySet,
} from '../../internal/viewportDrawing';

/**
 * The spatial registration from the source viewport to the target viewport:
 * the one added for the viewports of their rendering engines, else the one
 * added for their viewport ids alone.
 */
const getSpatialRegistration = (
  targetViewport: Types.IViewportId,
  sourceViewport: Types.IViewportId
) =>
  utilities.spatialRegistrationMetadataProvider.get(
    'spatialRegistrationModule',
    targetViewport.viewportId,
    sourceViewport.viewportId,
    targetViewport.renderingEngineId,
    sourceViewport.renderingEngineId
  );

/** Link the displayed planes. Pan and zoom change the camera focal point
 * within a plane, while the slice center stays fixed. The image that a mount
 * shows moves the targets as a scroll does. A better stage of the image on
 * display does not: a target that went to another slice meanwhile stays. */
export default async function imageSliceSyncCallback(
  synchronizerInstance: Synchronizer,
  sourceViewport: Types.IViewportId,
  targetViewport: Types.IViewportId,
  newImageEvent?: Event
): Promise<void> {
  const { detail } = (newImageEvent ??
    {}) as Partial<Types.EventTypes.NewImageEvent>;

  if (detail?.cause === 'betterStage') return;

  const source = getRenderingEngine(
    sourceViewport.renderingEngineId
  )?.getViewport(sourceViewport.viewportId) as PlanarViewport;
  const target = getRenderingEngine(
    targetViewport.renderingEngineId
  )?.getViewport(targetViewport.viewportId) as PlanarViewport;
  const options = synchronizerInstance.getOptions(
    targetViewport.viewportId,
    targetViewport.renderingEngineId
  );
  if (
    !source ||
    !target ||
    options?.disabled ||
    source.isDestroyed ||
    target.isDestroyed ||
    hasNoDisplaySet(source) ||
    hasNoDisplaySet(target)
  )
    return;

  let registration = getSpatialRegistration(targetViewport, sourceViewport);
  if (!areViewportsCoplanar(source, target, registration)) return;

  const center =
    source.getResolvedView?.()?.getSliceBasis?.()?.sliceCenterWorld ??
    acquiredPosition(source.getCurrentImageId?.());
  if (!center) return;

  if (!registration) {
    if (
      source.getFrameOfReferenceUID() === target.getFrameOfReferenceUID() &&
      options?.useInitialPosition !== false
    ) {
      registration = mat4.create();
    } else {
      utilities.calculateViewportsSpatialRegistration(source, target);
      registration = getSpatialRegistration(targetViewport, sourceViewport);
      if (!registration) return;
    }
  }

  const point = vec3.transformMat4(
    [0, 0, 0],
    center,
    registration
  ) as Types.Point3;
  const imageIndex = nearestSlice(target, point);
  if (imageIndex != null && imageIndex !== target.getCurrentImageIdIndex()) {
    await utilities.jumpToSlice(target.element, { imageIndex });
  }
}

function acquiredPosition(id?: string): Types.Point3 | undefined {
  return id && metaData.get('imagePlaneModule', id)?.imagePositionPatient;
}

function nearestSlice(target: PlanarViewport, point: Types.Point3) {
  const basis = target.getResolvedView?.()?.getSliceBasis?.();
  const volumeId = target.getVolumeId?.();
  if (basis && volumeId && drawsFromVolume(target)) {
    const { viewPlaneNormal, viewUp } = basis;
    return utilities
      .getVolumeSliceGrid({
        volumeId,
        orientation: { viewPlaneNormal, viewUp },
      })
      .getSliceIndex(point);
  }

  // Acquired planes can be irregularly spaced or stored in either order.
  // Ignore in-plane displacement when measuring the distance to each plane.
  const ids = target.getImageIds?.() ?? [];
  let nearest: number | undefined;
  let min = Infinity;
  const offset = vec3.create();
  for (let i = 0; i < ids.length; i++) {
    const origin = acquiredPosition(ids[i]);
    if (!origin) continue;
    const distance = basis
      ? Math.abs(
          vec3.dot(vec3.subtract(offset, point, origin), basis.viewPlaneNormal)
        )
      : vec3.distance(point, origin);
    if (distance < min) {
      min = distance;
      nearest = i;
    }
  }
  // A legacy adapter without a slice basis can expose volume image IDs
  // in reverse scroll order. The resolved grid already uses scroll order.
  return nearest !== undefined && !basis && drawsFromVolume(target)
    ? ids.length - 1 - nearest
    : nearest;
}
