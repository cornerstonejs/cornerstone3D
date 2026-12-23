import type {
  Types,
  PlanarViewport,
  RenderPlanChangedEventDetail,
} from '@cornerstonejs/core';
import {
  getEnabledElement,
  Enums,
  getEnabledElementByIds,
} from '@cornerstonejs/core';
import {
  segmentationRenderingEngine,
  triggerSegmentationRender,
} from '../../stateManagement/segmentation/SegmentationRenderingEngine';
import { SegmentationRepresentations } from '../../enums';
import getViewportLabelmapRenderMode from '../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import {
  canRenderVolumeViewportLabelmapAsImage,
  cutsLabelmapOfOtherImages,
} from '../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { getSegmentationRepresentations } from '../../stateManagement/segmentation/getSegmentationRepresentation';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import {
  changesLabelmapMount,
  syncVolumeLabelmapSlab,
} from '../../tools/displayTools/Labelmap/labelmapRenderPlan/volumeLabelmapPlan';
import { syncStackLabelmapActors } from '../../tools/displayTools/Labelmap/syncStackLabelmapActors';

const enable = function (element: HTMLDivElement): void {
  if (!element) {
    return;
  }

  const enabledElement = getEnabledElement(element);

  if (!enabledElement) {
    return;
  }

  const { viewport } = enabledElement;
  const isPlanarViewport = viewport.type === Enums.ViewportType.PLANAR;
  const canUseStackImageEvents =
    typeof (viewport as { getCurrentImageId?: () => string })
      .getCurrentImageId === 'function';

  if (isPlanarViewport) {
    element.addEventListener(
      Enums.Events.CAMERA_MODIFIED,
      _imageChangeEventListener as EventListener
    );
    element.addEventListener(
      Enums.Events.NEW_IMAGE,
      _imageChangeEventListener as EventListener
    );
    element.addEventListener(
      Enums.Events.RENDER_PLAN_CHANGED,
      onRenderPlanChanged as EventListener
    );
  }

  if (
    !canUseStackImageEvents ||
    getViewportLabelmapRenderMode(viewport) !== 'image'
  ) {
    return;
  }

  if (viewport.type === Enums.ViewportType.VIDEO) {
    element.addEventListener(
      Enums.Events.NEW_IMAGE,
      _imageChangeEventListener as EventListener
    );
  }

  // this listener handles the segmentation modifications
  // we only listen to the image_rendered once and then remove it
  // the main event to listen here is the camera_modified of a planar viewport
  element.addEventListener(
    Enums.Events.IMAGE_RENDERED,
    _imageChangeEventListener as EventListener
  );
};

const disable = function (element: HTMLDivElement): void {
  element.removeEventListener(
    Enums.Events.IMAGE_RENDERED,
    _imageChangeEventListener as EventListener
  );
  element.removeEventListener(
    Enums.Events.CAMERA_MODIFIED,
    _imageChangeEventListener as EventListener
  );
  element.removeEventListener(
    Enums.Events.NEW_IMAGE,
    _imageChangeEventListener as EventListener
  );
  element.removeEventListener(
    Enums.Events.RENDER_PLAN_CHANGED,
    onRenderPlanChanged as EventListener
  );
};

// Depth changes can keep both the camera and the renderer unchanged. Ignore
// the mask’s own updates, but follow the reference image in a fusion.
function onRenderPlanChanged({
  detail,
}: CustomEvent<RenderPlanChangedEventDetail>) {
  const { viewportId, renderingEngineId, current, previous } = detail;
  if (
    !previous ||
    (current.slab === previous.slab && current.draw === previous.draw)
  ) {
    return;
  }

  const viewport = getEnabledElementByIds(
    viewportId,
    renderingEngineId
  )?.viewport;
  if (
    !viewport ||
    (current.role !== 'source' &&
      !viewport
        .getDisplaySets?.({ includeSegmentations: false })
        .some(({ displaySetId }) => displaySetId === current.displaySetId))
  )
    return;
  const labelmaps = getSegmentationRepresentations(viewport)?.filter(
    ({ type }) => type === SegmentationRepresentations.Labelmap
  );
  if (!labelmaps?.length) return;

  // The segmentation render comes a frame after the picture. A slab that goes
  // would leave the labels of other slices on this one until then, and a slab
  // that comes would miss the labels in its depth.
  const segmentations = labelmaps
    .map(({ segmentationId }) => getSegmentation(segmentationId))
    .filter(Boolean);
  segmentations.forEach((segmentation) =>
    syncVolumeLabelmapSlab(viewport, segmentation)
  );
  if (
    !segmentations.some((segmentation) =>
      changesLabelmapMount(viewport, segmentation)
    )
  ) {
    triggerSegmentationRender(viewport);
    return;
  }
  const release = (viewport as PlanarViewport).holdDraws();
  void segmentationRenderingEngine.renderNow(viewport).finally(release);
}

/**
 *  When the image is rendered, check what tools can be rendered for this element.
 *
 * - First we get all tools which are active, passive or enabled on the element.
 * - If any of these tools have a `renderAnnotation` method, then we render them.
 * - Note that these tools don't necessarily have to be instances of  `AnnotationTool`,
 *   Any tool may register a `renderAnnotation` method (e.g. a tool that displays an overlay).
 *
 * @param evt - The normalized IMAGE_RENDERED event.
 */
function _imageChangeEventListener(evt) {
  const eventData = evt.detail;
  const { viewportId, renderingEngineId } = eventData;
  const enabledElement = getEnabledElementByIds(
    viewportId,
    renderingEngineId
  ) as { viewport: Types.IViewport } | undefined;

  if (!enabledElement) {
    return;
  }

  const { viewport } = enabledElement;
  const representations = getSegmentationRepresentations(viewport);

  if (!representations?.length) {
    return;
  }

  const labelmapRepresentations = representations.filter(
    (representation) =>
      representation.type === SegmentationRepresentations.Labelmap
  );

  // A stack fires CAMERA_MODIFIED when an image is asked for and NEW_IMAGE
  // when it is there. Until then the labelmap stays with the image before.
  // A labelmap that is cut at the plane of the view needs no event: each draw
  // brings it there (`updateVolumeLabelmapImageMapperActors`).
  if (
    evt.type === Enums.Events.CAMERA_MODIFIED &&
    viewport.viewportStatus === Enums.ViewportStatus.LOADING
  ) {
    return;
  }

  if (getViewportLabelmapRenderMode(viewport) !== 'image') {
    return;
  }

  if (canRenderVolumeViewportLabelmapAsImage(viewport)) {
    return;
  }

  if (
    typeof (viewport as { getCurrentImageId?: () => string })
      .getCurrentImageId !== 'function'
  ) {
    return;
  }

  const stackViewport = viewport as Types.IViewport & {
    element: HTMLDivElement;
  };

  labelmapRepresentations.forEach((representation) => {
    const { segmentationId } = representation;

    if (cutsLabelmapOfOtherImages(viewport, getSegmentation(segmentationId))) {
      return;
    }

    // if one or more actors were added to the viewport
    // we need to trigger a segmentation render
    // This is put here to make sure that the segmentation is rendered
    // for the initial image as well after that we don't need it since
    // camera modified is called when changing slices
    if (evt.type === Enums.Events.IMAGE_RENDERED) {
      // unsubscribe after the initial render, and before the sync below:
      // the sync renders the viewport, and a CPU render path draws
      // synchronously and fires IMAGE_RENDERED again inside that call,
      // which would re-enter this listener until the stack overflows
      stackViewport.element.removeEventListener(
        Enums.Events.IMAGE_RENDERED,
        _imageChangeEventListener as EventListener
      );
    }

    syncStackLabelmapActors(stackViewport as PlanarViewport, segmentationId);
  });
}

export default {
  enable,
  disable,
};
