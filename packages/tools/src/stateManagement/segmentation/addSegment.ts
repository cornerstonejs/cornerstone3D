import { dependOn } from '../records';
import { captureSegmentPixels } from './labelmapModel/segmentPixels';
import { utilities, type Types } from '@cornerstonejs/core';
import { check } from '../../display/evaluation';
import { syncSegments, validateSegmentOptions } from '../segmentationStore';
import {
  attach,
  canReattach,
  detach,
  getEntry,
  guard,
  isCurrent,
  protectedBy,
  rejectChange,
  segmentationEntry,
  pendingSegment,
  type Entry,
} from '../records';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import {
  bindingForEdit,
  ensureLabelmapState,
  removeSegmentBinding,
} from './labelmapModel';
import { triggerSegmentationModified } from './triggerSegmentationEvents';

export function insertSegment(mask: Segmentation, record: Segment) {
  const { segmentIndex } = record;
  const binding = bindingForEdit(mask, segmentIndex);
  if (binding)
    ensureLabelmapState(mask).segmentBindings[segmentIndex] = binding;
  mask.segments[segmentIndex] = record;
  mask.segmentOrder ??= Object.keys(mask.segments).map(Number);
  if (!mask.segmentOrder.includes(segmentIndex))
    mask.segmentOrder.push(segmentIndex);
  ensureLabelmapState(mask);
}

export function takeSegment(mask: Segmentation, index: number) {
  delete mask.segments[index];
  mask.segmentOrder = mask.segmentOrder?.filter((value) => value !== index);
  if (mask.representationData.Labelmap) removeSegmentBinding(mask, index);
}

/** While a first stroke is being planned, overlap handling may need a
 * binding. Publish the row only when at least one voxel actually changed. */
export function prepareSelectedSegment(entry: Entry) {
  if (!pendingSegment(entry)) return;
  const { segmentationId, segmentIndex } = entry.target;
  const mask = entry.parent.data() as Segmentation;
  insertSegment(mask, {
    segmentIndex,
    segmentUID: utilities.uuidv4(),
    label: 'Segment ' + segmentIndex,
    locked: false,
    cachedStats: {},
  });
  return (changed: boolean) => {
    if (!changed) {
      takeSegment(mask, segmentIndex);
      return;
    }
    attach(entry);
    entry.parent.revision++;
    triggerSegmentationModified(segmentationId);
  };
}

/**
 * Add one empty segment and select it unless select is false.
 * Restoring a creation uses its original identity, never an index lookup alone.
 */
export function addSegment(
  segmentationId: string,
  properties: Partial<Segment> = {},
  options: {
    select?: boolean;
    recordHistory?: boolean;
    viewport?: Types.IViewport;
  } = {}
): number | false {
  const parent = segmentationEntry(segmentationId);
  if (!guard(parent)) return false;
  if (options.viewport) {
    const result = check(options.viewport, 'edit', { segmentationId });
    if ('reason' in result)
      return rejectChange(result.reason, { segmentationId }, options.viewport);
  }
  const mask = parent.data() as Segmentation;
  validateSegmentOptions(properties);
  const segmentIndex =
    properties.segmentIndex ??
    Math.max(0, ...Object.keys(mask.segments).map(Number)) + 1;
  const target = { segmentationId, segmentIndex };
  if (getEntry(target))
    throw new Error('Segment already exists at index ' + segmentIndex);
  const record: Segment = {
    ...(utilities.deepClone(properties) as Partial<Segment>),
    segmentIndex,
    segmentUID: properties.segmentUID ?? utilities.uuidv4(),
    label: properties.label ?? 'Segment ' + segmentIndex,
    locked: properties.locked ?? false,
    cachedStats: utilities.deepClone(properties.cachedStats ?? {}),
  };
  if (
    Object.values(mask.segments).some(
      (segment) => segment.segmentUID === record.segmentUID
    )
  ) {
    throw new Error('Duplicate segmentUID ' + record.segmentUID);
  }
  const previous = mask.activeSegmentIndex;
  function add() {
    const current = parent.data() as Segmentation;
    insertSegment(current, record);
    if (options.select !== false) current.activeSegmentIndex = segmentIndex;
  }
  function notify() {
    parent.revision++;
    triggerSegmentationModified(segmentationId);
  }

  add();
  syncSegments(parent);
  const entry = getEntry(target);
  if (options.recordHistory && !record.locked) {
    const empty = captureSegmentPixels(mask, segmentIndex, true);
    utilities.HistoryMemo.DefaultHistoryMemo.push(
      dependOn<Types.Memo>(
        {
          id: record.segmentUID,
          operationType: 'segment',
          canRestore(undo, presence) {
            if (
              undo
                ? !isCurrent(entry) ||
                  [...entry.children].some(
                    (child) => presence?.get(child) !== false
                  )
                : !canReattach(entry)
            )
              return 'retired';
            if (undo && !empty(parent.data() as Segmentation)) return 'retired';
            presence?.set(entry, !undo);
            return !protectedBy(entry, 'readOnly');
          },
          onBlocked: () => rejectChange('readOnly', target),
          restoreMemo(undo = true) {
            if (undo) {
              const current = parent.data() as Segmentation;
              const active = current.activeSegmentIndex === segmentIndex;
              takeSegment(current, segmentIndex);
              detach(entry, true);
              if (active) current.activeSegmentIndex = previous;
            } else {
              add();
              attach(entry);
            }
            notify();
          },
        },
        [entry]
      )
    );
  }
  notify();
  return segmentIndex;
}
