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
import { triggerSegmentationRender } from '../../stateManagement/segmentation/SegmentationRenderingEngine';
import { SegmentationRepresentations } from '../../enums';
import getViewportLabelmapRenderMode from '../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import {
  canRenderVolumeViewportLabelmapAsImage,
  cutsLabelmapOfOtherImages,
  getVolumeViewportLabelmapImageMapperState,
} from '../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { getSegmentationRepresentations } from '../../stateManagement/segmentation/getSegmentationRepresentation';
import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { syncStackLabelmapActors } from '../../tools/displayTools/Labelmap/syncStackLabelmapActors';
import { placeVolumeLabelmapImageMapperActors } from '../../tools/displayTools/Labelmap/volumeLabelmapImageMapper';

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
  const viewport = getEnabledElement(element)?.viewport;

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

  if (viewport) {
    perViewportManualTriggers.delete(viewport);
  }
};

const perViewportManualTriggers = new WeakMap<Types.IViewport, string>();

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
  if (
    !getSegmentationRepresentations(viewport)?.some(
      ({ type }) => type === SegmentationRepresentations.Labelmap
    )
  )
    return;

  perViewportManualTriggers.delete(viewport);
  triggerSegmentationRender(viewport);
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
    perViewportManualTriggers.delete(viewport);
    return;
  }

  const labelmapRepresentations = representations.filter(
    (representation) =>
      representation.type === SegmentationRepresentations.Labelmap
  );

  const volumeImageMapperSegmentation = labelmapRepresentations
    .map(({ segmentationId }) => getSegmentation(segmentationId))
    .find((segmentation) =>
      canRenderVolumeViewportLabelmapAsImage(viewport, segmentation)
    );
  const hasVolumeImageMapperRepresentation = !!volumeImageMapperSegmentation;

  if (
    evt.type === Enums.Events.NEW_IMAGE &&
    viewport.type === Enums.ViewportType.PLANAR &&
    !hasVolumeImageMapperRepresentation
  ) {
    return;
  }

  if (
    evt.type === Enums.Events.CAMERA_MODIFIED ||
    (evt.type === Enums.Events.NEW_IMAGE &&
      viewport.type === Enums.ViewportType.PLANAR)
  ) {
    if (hasVolumeImageMapperRepresentation) {
      labelmapRepresentations.forEach(({ segmentationId }) => {
        placeVolumeLabelmapImageMapperActors({
          viewport,
          segmentationId,
          segmentation: getSegmentation(segmentationId),
        });
      });

      const nextState = getVolumeViewportLabelmapImageMapperState(
        viewport,
        volumeImageMapperSegmentation
      );
      const previousState = perViewportManualTriggers.get(viewport);

      if (previousState !== nextState.key) {
        perViewportManualTriggers.set(viewport, nextState.key);
        triggerSegmentationRender(viewport);
        return;
      }

      if (
        evt.type === Enums.Events.NEW_IMAGE ||
        canRenderVolumeViewportLabelmapAsImage(viewport)
      ) {
        return;
      }
    }

    // A planar viewport fires CAMERA_MODIFIED when it scrolls, so the stack
    // labelmap is synced here.
    const isPlanar = viewport.type === Enums.ViewportType.PLANAR;
    if (!isPlanar) {
      perViewportManualTriggers.delete(viewport);
      return;
    }

    // Fall through to the stack labelmap sync below.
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
