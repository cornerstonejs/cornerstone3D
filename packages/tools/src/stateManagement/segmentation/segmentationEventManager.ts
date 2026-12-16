import { eventTarget, utilities, type Types } from '@cornerstonejs/core';
import { Events, type SegmentationRepresentations } from '../../enums';
import { onDetach } from '../records';
import { triggerSegmentationModified } from './triggerSegmentationEvents';
import { getSegmentation } from './getSegmentation';
import { getSegmentationRepresentationDisplay } from './SegmentationRepresentationDisplayRegistry';

type Update = (segmentationId: string) => Promise<void>;
type Owners = Map<Types.IViewport | undefined, Update>;
type Listener = { owners: Owners; dispose: () => void };
const listeners = new Map<string, Map<string, Listener>>();
const log = utilities.logger.toolsLog.getLogger('segmentationEventManager');

/** Labelmap surfaces are owned by the segmentation. A viewport listener
 * would overwrite a supplied surface or rebuild the wrong dimension group. */
export function addDefaultSegmentationListener(
  viewport: Types.IViewport,
  id: string,
  type: SegmentationRepresentations
) {
  if (type === 'Surface' && getSegmentation(id)?.representationData.Labelmap)
    return;
  const update =
    getSegmentationRepresentationDisplay(type)?.getUpdateFunction?.(viewport);
  if (update) addSegmentationListener(id, type, update, viewport);
}

export function addSegmentationListener(
  id: string,
  type: string,
  update: Update,
  viewport?: Types.IViewport
) {
  const types = listeners.get(id) ?? new Map<string, Listener>();
  listeners.set(id, types);
  let current = types.get(type);
  if (!current) {
    const owners: Owners = new Map();
    let timer: ReturnType<typeof setTimeout>;
    const changed = (event: CustomEvent) => {
      if (event.detail?.segmentationId !== id || event.detail?.voxelsUnchanged)
        return;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!owners.size || !getSegmentation(id)?.representationData[type])
          return;
        const run = owners.get(undefined) ?? owners.values().next().value;
        try {
          await run(id);
          if (owners.size) triggerSegmentationModified(id);
        } catch (error) {
          log.error(error);
        }
      }, 300);
    };
    eventTarget.addEventListener(Events.SEGMENTATION_DATA_MODIFIED, changed);
    current = {
      owners,
      dispose() {
        clearTimeout(timer);
        owners.clear();
        eventTarget.removeEventListener(
          Events.SEGMENTATION_DATA_MODIFIED,
          changed
        );
      },
    };
    types.set(type, current);
  }
  current.owners.set(viewport, update);
}

export function removeSegmentationListener(
  id: string,
  type: string,
  viewport?: Types.IViewport
) {
  const types = listeners.get(id);
  const item = types?.get(type);
  if (!item) return;
  item.owners.delete(viewport);
  if (item.owners.size) return;
  item.dispose();
  types.delete(type);
  if (!types.size) listeners.delete(id);
}

export function removeAllSegmentationListeners(id: string) {
  const types = listeners.get(id);
  if (!types) return;
  for (const item of types.values()) item.dispose();
  listeners.delete(id);
}

onDetach(({ target }) => {
  if (target.segmentationId && target.segmentIndex === undefined) {
    removeAllSegmentationListeners(target.segmentationId);
  }
});
