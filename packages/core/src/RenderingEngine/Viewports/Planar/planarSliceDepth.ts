import type vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import type {
  PlanarResolvedICamera,
  PlanarVtkImageAdapterContext,
} from './PlanarViewportTypes';

const SLICE_OVERLAY_DEPTH_EPSILON = 1e-4;

/**
 * The actors that draw acquired frames. The overlay order of a volume slice
 * skips them, so a frame actor sits at the depth of its source.
 */
export const acquiredFrameActors = new WeakSet<object>();

/** @internal The depth order of a slice actor; acquired frame actors do not count. */
export function getImageSliceOverlayOrder(
  renderer: PlanarVtkImageAdapterContext['vtk']['renderer'],
  actor: vtkImageSlice
): number {
  const imageSliceActors = renderer
    .getActors()
    .filter(
      (currentActor) =>
        currentActor?.getClassName?.() === 'vtkImageSlice' &&
        !acquiredFrameActors.has(currentActor)
    );

  return Math.max(0, imageSliceActors.indexOf(actor));
}

/**
 * @internal The depth order of a slice actor at a camera sync. The source is
 * 0. An overlay is 1 plus its place among the slice actors of the overlays,
 * with all segmentations in front of the image layers. Within each group
 * the order follows the renderer. A remount in place puts the new actor in the
 * place of the old one in the renderer, and a labelmap or another actor may be
 * added at any time, so the order is read again at each sync and never kept
 * from `addData`. An actor that is not yet an overlay of the
 * viewport takes its place among all slice actors, at least 1.
 */
export function getSliceActorDepthOrder(
  ctx: Pick<PlanarVtkImageAdapterContext, 'viewport' | 'vtk'>,
  displaySetId: string,
  actor: vtkImageSlice
): number {
  if (ctx.viewport.isCurrentDisplaySetId(displaySetId)) {
    return 0;
  }

  const overlayActors = new Map<object, boolean>();
  for (const { actor, reference } of ctx.viewport.getOverlayActors()) {
    overlayActors.set(actor, reference?.kind === 'segmentation');
  }
  const overlaySliceActors = ctx.vtk.renderer
    .getActors()
    .filter(
      (currentActor) =>
        currentActor?.getClassName?.() === 'vtkImageSlice' &&
        !acquiredFrameActors.has(currentActor) &&
        overlayActors.has(currentActor)
    )
    .sort(
      (a, b) => Number(overlayActors.get(a)) - Number(overlayActors.get(b))
    );
  const index = overlaySliceActors.indexOf(actor);

  return index >= 0
    ? index + 1
    : Math.max(1, getImageSliceOverlayOrder(ctx.vtk.renderer, actor));
}

/**
 * @internal Moves a slice actor along the view normal by its overlay order.
 * `planeOffset` adds a move in world units, which a render path whose slice
 * does not lie on the view plane uses to bring it onto that plane.
 */
export function updateSliceActorDepthOffset(
  actor: vtkImageSlice,
  activeSourceICamera?: Pick<PlanarResolvedICamera, 'viewPlaneNormal'>,
  overlayOrder = 0,
  planeOffset = 0
): void {
  if (
    !activeSourceICamera?.viewPlaneNormal ||
    (overlayOrder <= 0 && planeOffset === 0)
  ) {
    actor.setPosition(0, 0, 0);
    return;
  }

  const [x, y, z] = activeSourceICamera.viewPlaneNormal;
  const offset =
    Math.max(0, overlayOrder) * SLICE_OVERLAY_DEPTH_EPSILON + planeOffset;

  // Keep later slice actors microscopically closer to the camera to avoid
  // depth-buffer ties between coplanar fusion overlays.
  actor.setPosition(x * offset, y * offset, z * offset);
}
