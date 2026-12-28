import type { Types } from '@cornerstonejs/core';
import { check } from './evaluation';
import { trackInteraction } from './interactions';
import {
  captureRevision,
  getEntry,
  editEntry,
  rejectChange,
} from '../stateManagement/records';
import type { DisplayAction, FindingTarget } from './types';

/** The image, the slice and the time point that a pane shows. */
export function placeOf(viewport: Types.IViewport): string {
  const ref = viewport.getViewReference?.();
  return JSON.stringify([
    viewport.getViewReferenceId?.(),
    ref?.displaySetId,
    ref?.referencedImageId,
    ref?.sliceIndex,
    ref?.dimensionGroupNumber,
  ]);
}

/** Bind an async calculation to the data, access and slice it started on.
 * A successful result is consumed synchronously after the final checks. */
export async function runEdit<T>(
  viewport: Types.IViewport,
  target: FindingTarget,
  action: DisplayAction,
  compute: (signal: AbortSignal) => Promise<T>,
  apply: (result: T) => void,
  stillSelected: () => boolean = () => true
): Promise<boolean> {
  const entry =
    action === 'paint' || action === 'addContour'
      ? editEntry(target)
      : getEntry(target);
  if (!entry) return rejectChange('noTarget', target, viewport);
  const initial = check(viewport, action, target);
  if ('reason' in initial)
    return rejectChange(initial.reason, target, viewport);

  const current = captureRevision(entry);
  if (!current()) return rejectChange('changedWhileRunning', target, viewport);
  const original = placeOf(viewport);
  const controller = new AbortController();
  const done = trackInteraction({
    viewport,
    entry,
    cancel: () => controller.abort(),
  });
  try {
    const value = await compute(controller.signal);
    if (controller.signal.aborted || viewport.isDestroyed) return false;
    if (!current() || original !== placeOf(viewport) || !stillSelected()) {
      return rejectChange('changedWhileRunning', target, viewport);
    }
    const decision = check(viewport, action, target);
    if ('reason' in decision)
      return rejectChange(decision.reason, target, viewport);
    apply(value);
    return true;
  } catch (error) {
    if (controller.signal.aborted) return false;
    throw error;
  } finally {
    done();
  }
}
