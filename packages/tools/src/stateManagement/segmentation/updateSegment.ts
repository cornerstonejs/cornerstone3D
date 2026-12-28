import { editFields } from '../../display/fieldEdit';
import type { Types } from '@cornerstonejs/core';
import { getEntry, guard, rejectChange } from '../records';
import type { SegmentTarget } from '../../display/types';
import type { Segment } from '../../types/SegmentationStateTypes';
import { triggerSegmentationModified } from './triggerSegmentationEvents';
import { check } from '../../display/evaluation';

export type SegmentPatch = Partial<
  Pick<Segment, 'label' | 'color' | 'cachedStats'>
>;

/**
 * Patch one segment without submitting a stale copy of its siblings or access
 * state. A new label or color is one step in history. Statistics alone are
 * derived, so they take none. Give the labels and colors that an application
 * loads to `addSegmentations` or `updateSegmentations`.
 */
export function updateSegment(
  target: SegmentTarget,
  patch: SegmentPatch,
  options: { viewport?: Types.IViewport } = {}
): boolean {
  const entry = getEntry(target);
  if (!entry || !target.segmentIndex) return rejectChange('noTarget', target);
  // Recomputing display statistics does not edit a segment or retire another
  // calculation started from the same pixels.
  const derived = Object.keys(patch).every((key) => key === 'cachedStats');
  if (!derived && !guard(entry)) return false;
  if (!derived && options.viewport) {
    const answer = check(options.viewport, 'edit', target);
    if ('reason' in answer)
      return rejectChange(answer.reason, target, options.viewport);
  }
  for (const key of Object.keys(patch)) {
    if (!['label', 'color', 'cachedStats'].includes(key)) {
      throw new Error('Unknown segment property ' + key);
    }
  }
  return editFields(
    entry,
    () => entry.data() as Segment,
    patch,
    !derived,
    () => {
      if (!derived) entry.revision++;
      triggerSegmentationModified(target.segmentationId);
    }
  );
}
