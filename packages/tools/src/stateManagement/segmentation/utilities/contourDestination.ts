import { utilities, type Types } from '@cornerstonejs/core';
import type { Segment, Segmentation } from '../../../types';
import type { SegmentTarget, SegmentationTarget } from '../../../display/types';
import {
  attach,
  canReattach,
  detach,
  getEntry,
  isCurrent,
  protectedBy,
  rejectChange,
  segmentationEntry,
} from '../../../display/targets';
import { syncSegments } from '../../../display/segmentationStore';
import { insertSegment, takeSegment } from '../addSegment';
import { triggerSegmentationModified } from '../triggerSegmentationEvents';
import { editable } from './contourEdits';

/** Call after computing and checking the entire operation. The row and its
 * contents share a lifetime on undo, including when the index is reused. */
export function contourDestination(
  to: SegmentTarget | SegmentationTarget,
  viewport?: Types.IViewport,
  properties: Partial<Pick<Segment, 'color' | 'label'>> = {}
) {
  const { segmentationId } = to;
  const parent = segmentationEntry(segmentationId);
  if (!parent) return rejectChange('noTarget', to, viewport);
  const mask = () => parent.data() as Segmentation;
  const segmentIndex =
    to.segmentIndex ??
    Math.max(0, ...Object.keys(mask().segments).map(Number)) + 1;
  const target = { segmentationId, segmentIndex };
  const existing = getEntry(target);
  if (!editable(existing ? target : { segmentationId }, viewport)) return false;
  const record: Segment = existing
    ? (existing.data() as Segment)
    : {
        segmentIndex,
        segmentUID: utilities.uuidv4(),
        label: properties.label ?? 'Segment ' + segmentIndex,
        color: properties.color,
        locked: false,
        cachedStats: {},
      };
  if (!existing) {
    insertSegment(mask(), record);
    syncSegments(parent);
  }
  const entry = getEntry(target);
  return {
    target,
    entry,
    created: !existing,
    canRestore(undo: boolean) {
      if (!existing && !undo ? !canReattach(entry) : !isCurrent(entry))
        return 'retired' as const;
      return !protectedBy(entry, 'readOnly');
    },
    restore() {
      if (existing) return;
      insertSegment(mask(), record);
      attach(entry);
    },
    remove() {
      if (existing) return;
      takeSegment(mask(), segmentIndex);
      detach(entry, true);
    },
    changed() {
      if (!existing) triggerSegmentationModified(segmentationId);
    },
  };
}
