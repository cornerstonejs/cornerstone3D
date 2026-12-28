import { Enums, utilities } from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import { vec3 } from 'gl-matrix';
import {
  createSurfaceActor,
  setSurface,
  updateSurfacePlane,
  type SurfaceCutPlane,
} from './surfaceActor';
import { getSourceRenderPlanLayer } from '../../../utilities/viewport/getRenderPlanLayer';
import { getSliceCutPlane } from '../../../utilities/math/polyline/cutSurfaceWithParallelPlanes';

const log = utilities.logger.toolsLog.getLogger(
  'tools',
  'displayTools',
  'Surface',
  'surfaceSliceProps'
);

/** A slice whose normal is this close to the view's is a slice of the view. */
const PARALLEL = 1 - 1e-6;

/**
 * The planes of the slices of a turned view move by float rounding when the
 * camera pans, by micrometres. A plane of the same slice within this, in mm,
 * keeps the cut, so a pan does not cut again.
 */
const SAME_PLANE = 1e-3;

/**
 * The surfaces that a planar viewport shows, by representation UID, the
 * listener that keeps them at the slice on display, and the last cut plane
 * with its slice.
 */
type SliceSurfaces = {
  actors: Map<string, vtkActor>;
  onCameraModified: (evt: Event) => void;
  cut?: { plane: SurfaceCutPlane; sliceIndex: number };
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
 * The plane at which a viewport cuts its surfaces: the centre of the slice
 * that it shows, the slice whose centre lies nearest the plane that it
 * draws, in world coordinates. The contour way cuts that slice at the same
 * plane (`getSliceCutPlane`), so the two ways show the same lines. A
 * viewport without slices cuts the plane that it draws.
 */
function slicePlaneOf(
  viewport: PlanarViewport,
  sliceSurfaces: SliceSurfaces,
  focalPoint: Types.Point3,
  viewNormal: Types.Point3
): SurfaceCutPlane {
  let nearest: { plane: SurfaceCutPlane; sliceIndex: number } | undefined;
  let distance = Infinity;
  for (const { sliceIndex, planes } of utilities.getSlicesClippingPlanes(
    viewport
  )) {
    const plane = getSliceCutPlane(planes) as SurfaceCutPlane;
    if (Math.abs(vec3.dot(plane.normal, viewNormal)) < PARALLEL) continue;
    const away = Math.abs(vec3.dot(plane.normal, focalPoint) - plane.offset);
    if (away < distance) {
      nearest = { plane, sliceIndex };
      distance = away;
    }
  }
  if (!nearest)
    return { normal: viewNormal, offset: vec3.dot(viewNormal, focalPoint) };
  const kept = sliceSurfaces.cut;
  if (
    kept?.sliceIndex === nearest.sliceIndex &&
    vec3.dot(kept.plane.normal, nearest.plane.normal) > PARALLEL &&
    Math.abs(kept.plane.offset - nearest.plane.offset) < SAME_PLANE
  )
    return kept.plane;
  sliceSurfaces.cut = nearest;
  return nearest.plane;
}

/**
 * Cuts the surfaces at the centre of the slice on display, and moves the
 * lines onto the plane that the viewport draws, the plane of the focal point
 * of its camera. A view turned to an oblique plane can draw a fraction of a
 * slice from that centre, where the slice would hide lines left at the
 * centre.
 *
 * @returns Whether what one of the actors draws changed.
 */
function updatePlane(
  viewport: PlanarViewport,
  sliceSurfaces: SliceSurfaces,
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
  let plane: SurfaceCutPlane | undefined;
  let position: Types.Point3 | undefined;
  if (cameraFocalPoint && viewPlaneNormal) {
    const length = vec3.length(viewPlaneNormal);
    const viewNormal = [0, 1, 2].map(
      (axis) => viewPlaneNormal[axis] / length
    ) as Types.Point3;
    plane = slicePlaneOf(viewport, sliceSurfaces, cameraFocalPoint, viewNormal);
    const shift = vec3.dot(plane.normal, cameraFocalPoint) - plane.offset;
    // A tiny shift toward the camera prevents z fighting with the source
    // image. The viewport uses parallel projection.
    position = [0, 1, 2].map(
      (axis) => plane.normal[axis] * shift + viewNormal[axis] * 0.001
    ) as Types.Point3;
  }
  let changed = false;
  for (const actor of actors)
    changed = updateSurfacePlane(actor, plane, position) || changed;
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
      updatePlane(viewport, sliceSurfaces, actors.values()) &&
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
  const sliceSurfaces = getSliceSurfaces(viewport);
  const { actors } = sliceSurfaces;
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
  updatePlane(viewport, sliceSurfaces, [actor]);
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
