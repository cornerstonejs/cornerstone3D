import { Enums, type Types } from '@cornerstonejs/core';
import type { VolumeViewport3D } from '@cornerstonejs/core';
import SegmentationRepresentations from '../../../enums/SegmentationRepresentations';
import { getSurfaceRepresentationUID } from '../../../stateManagement/segmentation/helpers/getSegmentationActor';
import { resetViewportCamera } from '../../../utilities/setViewportCamera';
import { mountOf } from '../../../display/mounted';
import { describe } from '../../../display/evaluation';
import { scopeContext } from '../../../display/scope';
import { segmentationEntry } from '../../../stateManagement/records';
import { generatedSurfaceMount } from '../../../stateManagement/segmentation/generatedSurfaces';

// An intersection follows the mesh mounted on the 3D actor until its
// replacement is ready. Retiring the conversion must not erase the outline
// between frames, or keep the actor alive after unmount.
const mounted = new WeakMap<
  object,
  {
    segmentationId: string;
    surface: Types.ISurface;
    group?: number;
  }
>();

export function mountedSurfaces(
  viewport: VolumeViewport3D,
  segmentationId: string
) {
  return viewport
    .getActors()
    .map(({ actor }) => mounted.get(actor))
    .filter((item) => item?.segmentationId === segmentationId);
}

/**
 * Whether a surface goes on the viewport as a geometry display set: a next
 * 3D viewport.
 */
function showsSurfacesAsDisplaySets(
  viewport: Types.IViewport
): viewport is VolumeViewport3D {
  return viewport.type === Enums.ViewportType.VOLUME_3D;
}

/**
 * Mount a segment as a 3D geometry display set. Fit the camera on the
 * first mount only. A new mesh replaces the actor for the same segment,
 * while appearance changes update the existing actor in place.
 *
 * @param viewport - The next 3D viewport.
 * @param geometryId - The id of the cached geometry of the surface.
 * @param surface - The surface, with its colour and its visibility.
 * @param segmentationId - The id of the segmentation of the surface.
 */
async function addOrUpdateSurfaceDisplaySet(
  viewport: VolumeViewport3D,
  geometryId: string,
  surface: Types.ISurface,
  segmentationId: string
): Promise<void> {
  const representationUID = getSurfaceRepresentationUID(
    segmentationId,
    surface.segmentIndex
  );

  const appearance = {
    color: surface.color,
    visible: surface.visible !== false,
  };
  const previous = viewport
    .getActors()
    .find((entry) => entry.representationUID === representationUID);
  if (previous?.referencedId === geometryId) {
    viewport.setDisplaySetAppearance(geometryId, appearance);
    return;
  }
  // Mount the replacement before retiring the old actor. An empty 3D
  // viewport would fit the camera to the next mesh, losing the user's view.
  // Removing the display set also cancels its queued add, even before
  // the data provider has started. Keep the previous actor until success.
  const mount = mountOf(viewport);
  const owner = segmentationEntry(segmentationId);
  const request = generatedSurfaceMount(segmentationId, geometryId);
  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (!viewport.isDestroyed) viewport.removeDisplaySet(geometryId);
  };
  const check = () => {
    if (cancelled || !owner || !mount || viewport.isDestroyed) return;
    const live =
      owner === segmentationEntry(segmentationId) && mount === mountOf(viewport)
        ? describe(scopeContext(viewport), owner)
        : undefined;
    if (
      !live?.visible ||
      live.representation !== SegmentationRepresentations.Surface ||
      (request && !request.matchesPhase(viewport))
    )
      cancel();
  };
  request?.signal.addEventListener('abort', cancel);
  mount?.pending?.add(check);
  mount?.cleanup.add(cancel);
  try {
    check();
    if (cancelled) return;
    await viewport.addDisplaySet(geometryId, {
      role: 'overlay',
      segmentationOverlay: {
        kind: 'segmentation',
        segmentationId,
        representationUID,
      },
      appearance,
    });
    check();
  } finally {
    request?.signal.removeEventListener('abort', cancel);
    mount?.pending?.delete(check);
    mount?.cleanup.delete(cancel);
  }
  if (viewport.isDestroyed || cancelled) return;
  const entry = viewport
    .getActors()
    .find((item) => item.referencedId === geometryId);
  if (!entry) return;
  mounted.set(entry.actor, {
    segmentationId,
    surface,
    group: request?.group,
  });
  if (previous?.referencedId) viewport.removeDisplaySet(previous.referencedId);
  else resetViewportCamera(viewport, { resetDimensionGroup: false });
}

/** Remove just this viewport's surface bindings. */
function removeSurfaceDisplaySets(
  viewport: VolumeViewport3D,
  segmentationId: string,
  keep?: Set<string>
): void {
  const prefix = `${segmentationId}-${SegmentationRepresentations.Surface}-`;

  viewport.getActors().forEach(({ representationUID, referencedId }) => {
    if (
      !referencedId ||
      typeof representationUID !== 'string' ||
      !representationUID.startsWith(prefix) ||
      keep?.has(representationUID)
    ) {
      return;
    }

    viewport.removeDisplaySet(referencedId);
  });
}

export {
  addOrUpdateSurfaceDisplaySet,
  removeSurfaceDisplaySets,
  showsSurfacesAsDisplaySets,
};
