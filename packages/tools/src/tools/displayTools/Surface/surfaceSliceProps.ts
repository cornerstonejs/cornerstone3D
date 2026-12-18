import { Enums, utilities } from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import {
  createSurfaceActor,
  setSurface,
  updateSurfacePlane,
} from './surfaceActor';
import { getSourceRenderPlanLayer } from '../../../utilities/viewport/getRenderPlanLayer';

const log = utilities.logger.toolsLog.getLogger(
  'tools',
  'displayTools',
  'Surface',
  'surfaceSliceProps'
);

/**
 * The surfaces that a planar viewport shows, by representation UID, and the
 * listener that keeps them at the slice on display.
 */
type SliceSurfaces = {
  actors: Map<string, vtkActor>;
  onCameraModified: (evt: Event) => void;
};

/** The surfaces of each planar viewport. */
const sliceSurfacesByViewport = new WeakMap<PlanarViewport, SliceSurfaces>();

/** The viewports already told that they draw a whole surface as its cut. */
const warnedOfFullSurfaceOnCpu = new WeakSet<PlanarViewport>();

/**
 * Whether a surface goes on the viewport as a prop of its vtk.js renderer: a
 * next planar viewport, the only viewport other than a 3D one that has a
 * renderer.
 *
 * @param viewport - The viewport.
 * @returns Whether the viewport shows a surface as a prop of its renderer.
 */
function showsSurfacesAsSliceProps(
  viewport: Types.IViewport
): viewport is PlanarViewport {
  return (
    viewport.type !== Enums.ViewportType.VOLUME_3D &&
    typeof (viewport as Partial<PlanarViewport>).getRenderer === 'function'
  );
}

/**
 * Cuts the surfaces at the plane that the viewport draws, the plane of the
 * focal point of its camera. The view reference of a turned view gives the
 * centre of its nearest slice, which can lie a fraction of a slice behind the
 * drawn plane, where the slice hides the lines.
 *
 * @returns Whether what one of the actors draws changed.
 */
function updatePlane(
  viewport: PlanarViewport,
  actors: Iterable<vtkActor>
): boolean {
  const camera = viewport.getResolvedView?.()?.toICamera();
  const { cameraFocalPoint, viewPlaneNormal } =
    camera?.focalPoint && camera.viewPlaneNormal
      ? {
          cameraFocalPoint: camera.focalPoint,
          viewPlaneNormal: camera.viewPlaneNormal,
        }
      : (viewport.getViewReference() ?? {});
  let changed = false;
  for (const actor of actors)
    changed =
      updateSurfacePlane(actor, cameraFocalPoint, viewPlaneNormal) || changed;
  return changed;
}

/**
 * Whether a planar viewport draws its slice on the CPU, which draws the lines
 * of a surface prop and not its faces.
 */
function drawsOnCpu(viewport: PlanarViewport): boolean {
  return getSourceRenderPlanLayer(viewport)?.draw === 'canvas';
}

/**
 * The surfaces of a planar viewport. The first call makes the entry and
 * listens to the camera of the viewport, so the cut follows a scroll and a
 * change of orientation. A slice drawn on the CPU is drawn at once, before
 * `CAMERA_MODIFIED`, so a cut that changes then is drawn by a new render;
 * `NEW_IMAGE` comes before the draw of the new slice.
 */
function getSliceSurfaces(viewport: PlanarViewport): SliceSurfaces {
  let sliceSurfaces = sliceSurfacesByViewport.get(viewport);

  if (sliceSurfaces) {
    return sliceSurfaces;
  }

  const actors = new Map<string, vtkActor>();
  const onCameraModified = (evt: Event) => {
    if (viewport.isDestroyed) {
      releaseSliceSurfaces(viewport, sliceSurfaces);
      return;
    }

    if (
      updatePlane(viewport, actors.values()) &&
      evt.type === Enums.Events.CAMERA_MODIFIED
    ) {
      viewport.render();
    }
  };

  sliceSurfaces = { actors, onCameraModified };
  sliceSurfacesByViewport.set(viewport, sliceSurfaces);
  for (const event of [Enums.Events.CAMERA_MODIFIED, Enums.Events.NEW_IMAGE]) {
    viewport.element.addEventListener(event, onCameraModified);
  }

  return sliceSurfaces;
}

/**
 * Shows a surface of a segmentation on a planar viewport as a prop of its
 * vtk.js renderer (`getRenderer().addActor`), or updates the one that it
 * shows: its visibility, its colour, and its points and polys when their
 * number changed. The prop draws the lines where the surface crosses the
 * plane on display, and they follow each change of the camera; with
 * `renderFullSurface` it draws the whole surface where the slice is drawn on
 * the GPU, and its cut where the slice is drawn on the CPU, which draws lines
 * only. The tools draw the surfaces again after a change of render backend.
 * The viewport does not move: the legacy viewport reset its camera for a new
 * surface.
 *
 * @param viewport - The planar viewport.
 * @param surface - The surface, with its colour and its visibility.
 * @param representationUID - The representation UID of the surface.
 * @param renderFullSurface - Whether to draw the whole surface.
 */
function addOrUpdateSurfaceSliceProp(
  viewport: PlanarViewport,
  surface: Types.ISurface,
  representationUID: string,
  renderFullSurface = false
): void {
  const { actors } = getSliceSurfaces(viewport);
  let actor = actors.get(representationUID);

  if (!actor) {
    actor = createSurfaceActor();
    actors.set(representationUID, actor);
    viewport.getRenderer().addActor(actor);
  }

  const cpu = renderFullSurface && drawsOnCpu(viewport);

  if (cpu && !warnedOfFullSurfaceOnCpu.has(viewport)) {
    warnedOfFullSurfaceOnCpu.add(viewport);
    log.warn(
      `Viewport ${viewport.id} draws its slice on the CPU, which draws a surface as the lines where it crosses the slice: renderFullSurface draws the whole surface only where the slice is drawn on the GPU.`
    );
  }

  setSurface(actor, surface, renderFullSurface && !cpu);
  updatePlane(viewport, [actor]);
  viewport.render();
}

/**
 * Takes the surfaces of a segmentation out of the renderer of a planar
 * viewport. The viewport stops listening to its camera when it shows no
 * surface any more.
 *
 * @param viewport - The planar viewport.
 * @param representationUIDPrefix - The start of the representation UIDs of
 * the surfaces of the segmentation.
 * @param keptRepresentationUIDs - The representation UIDs of the surfaces
 * that stay. None when not given.
 */
function removeSurfaceSliceProps(
  viewport: PlanarViewport,
  representationUIDPrefix: string,
  keptRepresentationUIDs?: Set<string>
): void {
  const sliceSurfaces = sliceSurfacesByViewport.get(viewport);

  if (!sliceSurfaces) {
    return;
  }

  const renderer = viewport.getRenderer();

  for (const [representationUID, actor] of sliceSurfaces.actors) {
    if (
      representationUID.startsWith(representationUIDPrefix) &&
      !keptRepresentationUIDs?.has(representationUID)
    ) {
      renderer.removeActor(actor);
      sliceSurfaces.actors.delete(representationUID);
    }
  }

  if (!sliceSurfaces.actors.size) {
    releaseSliceSurfaces(viewport, sliceSurfaces);
  }

  viewport.render();
}

/**
 * Stops listening to the camera of a planar viewport for its surfaces, and
 * drops the entry of its surfaces.
 */
function releaseSliceSurfaces(
  viewport: PlanarViewport,
  sliceSurfaces: SliceSurfaces
): void {
  for (const event of [Enums.Events.CAMERA_MODIFIED, Enums.Events.NEW_IMAGE]) {
    viewport.element.removeEventListener(event, sliceSurfaces.onCameraModified);
  }
  sliceSurfacesByViewport.delete(viewport);
}

/**
 * Takes every surface out of the renderer of a viewport whose element is
 * disabled, stops listening to its camera and drops its entry, so nothing
 * of the tools keeps the viewport. It does not render. The tools call it on
 * ELEMENT_DISABLED, before the viewport is destroyed.
 *
 * @param viewport - The viewport of the disabled element.
 */
function removeSurfaceSlicePropsOfDisabledViewport(
  viewport: Types.IViewport
): void {
  if (!showsSurfacesAsSliceProps(viewport)) {
    return;
  }

  const sliceSurfaces = sliceSurfacesByViewport.get(viewport);

  if (!sliceSurfaces) {
    return;
  }

  const renderer = viewport.getRenderer();

  for (const actor of sliceSurfaces.actors.values()) {
    renderer?.removeActor(actor);
  }

  sliceSurfaces.actors.clear();
  releaseSliceSurfaces(viewport, sliceSurfaces);
}

/**
 * The actor entry of a surface that a planar viewport shows: the prop that
 * its renderer draws, with the representation UID of the surface as its uid.
 *
 * @param viewport - The planar viewport.
 * @param representationUID - The representation UID of the surface.
 * @returns The actor entry, or undefined when the viewport does not show the
 * surface.
 */
function getSurfaceSlicePropEntry(
  viewport: PlanarViewport,
  representationUID: string
): Types.ActorEntry | undefined {
  const actor = sliceSurfacesByViewport
    .get(viewport)
    ?.actors.get(representationUID);

  if (!actor) {
    return;
  }

  return { uid: representationUID, actor, representationUID };
}

export {
  addOrUpdateSurfaceSliceProp,
  getSurfaceSlicePropEntry,
  removeSurfaceSliceProps,
  removeSurfaceSlicePropsOfDisabledViewport,
  showsSurfacesAsSliceProps,
};
