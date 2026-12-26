import type { Types } from '@cornerstonejs/core';
import {
  viewportHasPan,
  viewportHasZoom,
  viewportProjection,
} from '@cornerstonejs/core';
import type { Synchronizer } from '../../store';
import {
  getGroupMember,
  getMemberShowingData,
  getSourceChange,
  getViewportOf,
  isSameFraming,
  setInStep,
  viewportKey,
} from './synchronizerGroup';

/** The options of a viewport of the synchronizer. */
type ZoomPanOptions = { syncPan?: boolean; syncZoom?: boolean };

type ZoomPanProjectionFraming = {
  pan?: Types.Point2;
  zoom?: number;
};

const zoomPanProjectionSelector = {
  pan: true,
  zoom: true,
};

/**
 * Identifies viewports whose semantic state can be updated directly.
 */
function viewportHasViewStateSetter(
  viewport: unknown
): viewport is { setViewState(viewState: unknown): void } {
  return (
    Boolean(viewport) &&
    typeof viewport === 'object' &&
    'setViewState' in viewport &&
    typeof viewport.setViewState === 'function'
  );
}

/**
 * Synchronizes zoom and pan through the viewport projection service when both
 * viewports expose projection adapters. A source that the projection service
 * knows and that has no zoom and no pan, as a 3D viewport that shows nothing,
 * has nothing to give: the target stays, and its zoom and pan members are
 * not asked. A target that has the zoom and the pan is not written and not
 * drawn.
 *
 * @returns False when the projection service does not do the
 *   synchronization, so the zoom and pan members of the viewports do it.
 */
function syncProjectionZoomPan(
  sourceViewport: unknown,
  targetViewport: Types.IViewport,
  options: ZoomPanOptions | undefined
): boolean {
  const sourceFraming = viewportProjection.getFraming<ZoomPanProjectionFraming>(
    sourceViewport,
    {
      selector: zoomPanProjectionSelector,
    }
  );

  if (!sourceFraming) {
    return false;
  }

  if (typeof sourceFraming.zoom !== 'number' && !sourceFraming.pan) {
    return true;
  }

  if (!viewportHasViewStateSetter(targetViewport)) {
    return false;
  }

  const framingPatch: ZoomPanProjectionFraming = {};

  if (options?.syncZoom !== false && typeof sourceFraming.zoom === 'number') {
    framingPatch.zoom = sourceFraming.zoom;
  }

  if (options?.syncPan !== false && sourceFraming.pan) {
    framingPatch.pan = sourceFraming.pan;
  }

  const targetFraming = viewportProjection.getFraming<ZoomPanProjectionFraming>(
    targetViewport,
    {
      selector: zoomPanProjectionSelector,
    }
  );

  if (isSameFraming(framingPatch, targetFraming)) {
    return true;
  }

  const nextViewState = viewportProjection.withFraming<
    object,
    ZoomPanProjectionFraming
  >(targetViewport, framingPatch);

  if (!nextViewState) {
    return false;
  }

  targetViewport.setViewState(nextViewState);
  targetViewport.render();

  return true;
}

/**
 * Gives one viewport the zoom and the pan of another, through the viewport
 * projection service, or else through their zoom and pan members, and
 * renders it when it took them. `options` say what the two share: `syncZoom`
 * or `syncPan` false leaves that one. The members set the zoom first, as the
 * pan is relative to the zoom.
 */
function copyZoomPan(
  from: Types.IViewport,
  to: Types.IViewport,
  options: ZoomPanOptions | undefined
): void {
  if (syncProjectionZoomPan(from, to, options)) {
    return;
  }

  if (
    options?.syncZoom !== false &&
    viewportHasZoom(from) &&
    viewportHasZoom(to)
  ) {
    to.setZoom(from.getZoom());
  }
  if (
    options?.syncPan !== false &&
    viewportHasPan(from) &&
    viewportHasPan(to)
  ) {
    to.setPan(from.getPan());
  }

  to.render();
}

/**
 * What two viewports of a synchronizer have in common: a zoom or a pan that
 * one of them does not sync is its own, and not the one of the group.
 */
function getCommonOptions(
  synchronizer: Synchronizer,
  viewports: Types.IViewportId[]
): ZoomPanOptions {
  const options = viewports.map(
    ({ viewportId, renderingEngineId }) =>
      synchronizer.getOptions(viewportId, renderingEngineId) as
        | ZoomPanOptions
        | undefined
  );

  return {
    syncZoom: options.every((option) => option?.syncZoom !== false),
    syncPan: options.every((option) => option?.syncPan !== false),
  };
}

/**
 * Synchronizer callback to synchronize the camera. Synchronization
 *
 * targetViewport.options.syncZoom set to false to not sync the zoom
 * targetViewport.options.syncPan set to false to not sync the pan
 *
 * Each viewport is read from its own rendering engine, and a source or a
 * target that is not enabled does nothing.
 *
 * A mount and a resize of the source (`getSourceChange`) are no change of the
 * group, as the camera position synchronizer reads them: they write no other
 * viewport, and the source takes the zoom and the pan of the group from the
 * first other viewport of the group in step with it (`getGroupMember`). With
 * no such viewport the source keeps its own. A pane that joins a group at its
 * mount so takes the zoom and the pan of the group; 5.x and the 6.0 betas
 * gave the group the fit of the joining pane.
 *
 * A scroll of the source gives the others the zoom and the pan of the source
 * too, and never changes the ones of the source. A scroll, a mount and a
 * resize carry the zoom and the pan of the group, so a viewport that does not
 * sync one of them does not give it either.
 *

 * @param synchronizerInstance - The Instance of the Synchronizer
 * @param sourceViewport - The list of IDs defining the source viewport.
 * @param targetViewport - The list of IDs defining the target viewport, different
 *   from sourceViewport
 * @param sourceEvent - The CAMERA_MODIFIED or the NEW_IMAGE event of the
 *   source.
 */
export default function zoomPanSyncCallback(
  synchronizerInstance: Synchronizer,
  sourceViewport: Types.IViewportId,
  targetViewport: Types.IViewportId,
  sourceEvent?: CustomEvent
): void {
  const change = getSourceChange(sourceEvent);
  const tViewport = getViewportOf(targetViewport);
  const sViewport = getViewportOf(sourceViewport);

  if (!change || !sViewport || !tViewport) {
    return;
  }

  if (change === 'join') {
    const group = getGroupMember(
      synchronizerInstance,
      sourceViewport,
      sourceEvent,
      getMemberShowingData
    );

    if (group && viewportKey(group.id) === viewportKey(targetViewport)) {
      copyZoomPan(
        group.viewport,
        sViewport,
        getCommonOptions(synchronizerInstance, [group.id, sourceViewport])
      );
      setInStep(synchronizerInstance, group.id);
      setInStep(synchronizerInstance, sourceViewport);
    }

    return;
  }

  copyZoomPan(
    sViewport,
    tViewport,
    getCommonOptions(
      synchronizerInstance,
      change === 'scroll' ? [sourceViewport, targetViewport] : [targetViewport]
    )
  );
  setInStep(synchronizerInstance, sourceViewport);
  setInStep(synchronizerInstance, targetViewport);
}
