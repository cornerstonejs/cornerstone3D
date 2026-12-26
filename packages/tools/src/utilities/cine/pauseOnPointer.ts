import {
  cache,
  getEnabledElement,
  getRenderingEngine,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import getToolForPointer from '../../eventDispatchers/shared/getToolForPointer';
import getAllSynchronizers from '../../store/SynchronizerManager/getAllSynchronizers';
import {
  isDynamicLabelmapImageCovered,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { ownGroup, playing, stopClip } from './playClip';
import Events from './events';
import { getViewportDrawing } from '../../internal/viewportDrawing';

const appearanceTools = new Set(['Pan', 'Zoom', 'WindowLevel']);

/** Follow only links that can move an image plane. The set also bounds
 * cycles and separates equal viewport IDs in different rendering engines. */
function upstream(viewport: Types.IViewport) {
  const panes = new Set([viewport]);
  const links = getAllSynchronizers().filter(
    (sync) => sync.synchronizesPosition && !sync.isDisabled()
  );
  for (const pane of panes) {
    for (const sync of links) {
      if (!sync.hasTargetViewport(pane.renderingEngineId, pane.id)) continue;
      for (const {
        renderingEngineId,
        viewportId,
      } of sync.getSourceViewports()) {
        const source =
          getRenderingEngine(renderingEngineId)?.getViewport(viewportId);
        if (source) panes.add(source);
      }
    }
  }
  return panes;
}

/** Whether a change of the shared dimension group changes the pane. */
export function follows(
  pane: Types.IViewport,
  volume: Types.IDynamicImageVolume
) {
  if (
    ownGroup(pane, volume) !== undefined ||
    getViewportDrawing(pane) === 'stack'
  )
    return false;
  const volumes =
    (
      pane as Types.IViewport & {
        getVolumeIds?(options: { includeSegmentations: boolean }): string[];
      }
    ).getVolumeIds?.({ includeSegmentations: true }) ?? [];
  if (volumes.includes(volume.volumeId)) return true;
  // A registered 4D mask can also be the only moving layer in a fusion.
  const firstImage = volume.getDimensionGroupImageIds?.(
    volume.dimensionGroupNumber
  )?.[0];
  return (
    !!firstImage &&
    volumes.some((id) => {
      const mask = cache.getVolume(id);
      return (
        isDynamicLabelmapVolume(mask) &&
        isDynamicLabelmapImageCovered(mask, firstImage)
      );
    })
  );
}

/** Stop before a host activates the pane or the double-click timer starts. */
export function pauseOnPointer(event: PointerEvent) {
  if (!playing.size) return;
  const host = event
    .composedPath()
    .find(
      (node): node is HTMLDivElement =>
        node instanceof HTMLDivElement && !!node.dataset.viewportUid
    );
  const enabled = getEnabledElement(host);
  if (!enabled) return;
  const tool = getToolForPointer(
    enabled,
    event,
    event.pointerType === 'touch'
      ? { touches: event.isPrimary === false ? 2 : 1 }
      : { buttons: event.buttons }
  );
  if (appearanceTools.has(tool?.getToolName())) return;
  const panes = upstream(enabled.viewport);
  for (const [data, { viewport, sharedVolume }] of [...playing]) {
    if (
      !panes.has(viewport) &&
      !(sharedVolume && [...panes].some((pane) => follows(pane, sharedVolume)))
    )
      continue;
    const { element } = viewport;
    if (
      playing.has(data) &&
      getEnabledElement(element)?.viewport === viewport
    ) {
      stopClip(element, { stopDynamicCine: false });
      utilities.triggerEvent(element, Events.CLIP_STOPPED, { element });
    }
  }
}
