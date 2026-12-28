import type { Types } from '@cornerstonejs/core';
import type { Synchronizer } from '../../store';
import {
  applyViewportFraming,
  getViewportFraming,
} from '../../utilities/viewportFraming';
import {
  getGroupMember,
  getMemberShowingData,
  getSourceChange,
  getViewportOf,
  isSameFraming,
  setInStep,
  viewportKey,
} from './synchronizerGroup';

/**
 * The fields of a framing that a selector names, or the whole
 * framing without a selector.
 */
function selectedFieldsOf(
  framing: unknown,
  selector?: Types.ViewFramingSelector
): unknown {
  if (!selector || !framing || typeof framing !== 'object') {
    return framing;
  }

  return Object.fromEntries(
    Object.entries(framing).filter(
      ([key]) => selector[key as keyof Types.ViewFramingSelector]
    )
  );
}

/**
 * Gives one viewport the framing of another, the fields that a selector
 * names, and renders it when it took them. A viewport that has them is not
 * written.
 */
function copyViewFraming(
  from: Types.IViewport | undefined,
  to: Types.IViewport | undefined,
  selector: Types.ViewFramingSelector | undefined
): void {
  const viewFraming = selectedFieldsOf(
    getViewportFraming(from, selector),
    selector
  );

  if (
    isSameFraming(viewFraming, getViewportFraming(to, selector)) ||
    !applyViewportFraming(to, viewFraming)
  ) {
    return;
  }

  to.render();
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
 * viewport, and the source takes the framing of the group from the first other
 * viewport of the group in step with it (`getGroupMember`). With no such
 * viewport the source keeps its own. A pane that joins a group at its mount
 * so takes the framing of the group; 5.x and the 6.0 betas gave the group the
 * fit of the joining pane. A scroll of the source gives the others its
 * framing too, and never changes its own.
 *

 * @param synchronizerInstance - The Instance of the Synchronizer
 * @param sourceViewport - The list of IDs defining the source viewport.
 * @param targetViewport - The list of IDs defining the target viewport, different
 *   from sourceViewport
 * @param sourceEvent - The CAMERA_MODIFIED or the NEW_IMAGE event of the
 *   source.
 * @param options - The options of the synchronizer: `viewFraming` is the
 *   selector of the framing to copy, all of it when not given.
 */
export default function viewFramingSyncCallback(
  synchronizerInstance: Synchronizer,
  sourceViewport: Types.IViewportId,
  targetViewport: Types.IViewportId,
  sourceEvent?: CustomEvent,
  options?: { viewFraming?: Types.ViewFramingSelector }
): void {
  const change = getSourceChange(sourceEvent);
  const tViewport = getViewportOf(targetViewport);
  const sViewport = getViewportOf(sourceViewport);
  const selector = options?.viewFraming;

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
      copyViewFraming(group.viewport, sViewport, selector);
      setInStep(synchronizerInstance, group.id);
      setInStep(synchronizerInstance, sourceViewport);
    }

    return;
  }

  copyViewFraming(sViewport, tViewport, selector);
  setInStep(synchronizerInstance, sourceViewport);
  setInStep(synchronizerInstance, targetViewport);
}
