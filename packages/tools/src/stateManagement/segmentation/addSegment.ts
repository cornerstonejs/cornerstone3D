import { utilities, type Types } from '@cornerstonejs/core';
import { check } from '../../display/evaluation';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import { performEdit } from '../editHistory';
import { finishWaitingInput } from '../../eventListeners/pointerState';
import {
  destinationEntry,
  getEntry,
  guard,
  rejectChange,
  segmentationEntry,
} from '../records';
import { validateSegmentOptions } from '../segmentationStore';
import { makePlace } from '../../utilities/segmentation/separateLayers';
import { nextSegmentIndex, segmentRow } from './segmentRow';
import { triggerSegmentationModified } from './triggerSegmentationEvents';

/**
 * Add one empty segment and select it unless select is false. This is one step
 * in history. Give the first segments of a mask to `addSegmentations`, and
 * segments that an application loads later to `updateSegmentations`. Those are
 * no edits of the user.
 */
export function addSegment(
  segmentationId: string,
  properties: Partial<Segment> = {},
  options: { select?: boolean; viewport?: Types.IViewport } = {}
): number | false {
  if (options.select !== false) finishWaitingInput();
  const parent = segmentationEntry(segmentationId);
  if (!guard(parent)) return false;
  if (options.viewport) {
    const result = check(options.viewport, 'edit', { segmentationId });
    if ('reason' in result)
      return rejectChange(result.reason, { segmentationId }, options.viewport);
  }
  const mask = () => parent.data() as Segmentation;
  validateSegmentOptions(properties);
  const segmentIndex = properties.segmentIndex ?? nextSegmentIndex(parent);
  const target = { segmentationId, segmentIndex };
  if (getEntry(target))
    throw new Error('Segment already exists at index ' + segmentIndex);
  const segmentUID = properties.segmentUID ?? utilities.uuidv4();
  if (
    Object.values(mask().segments).some(
      (segment) => segment.segmentUID === segmentUID
    )
  ) {
    throw new Error('Duplicate segmentUID ' + segmentUID);
  }
  // A stroke can wait for a decision at this number. It gets this segment.
  const entry = destinationEntry(target);
  makePlace(entry);
  const row = segmentRow(entry, {
    ...(utilities.deepClone(properties) as Partial<Segment>),
    segmentUID,
    label: properties.label ?? 'Segment ' + segmentIndex,
    locked: properties.locked ?? false,
    cachedStats: utilities.deepClone(properties.cachedStats ?? {}),
  });
  const previous = mask().activeSegmentIndex;
  performEdit({
    id: segmentUID,
    operationType: 'segment',
    items: [row.item],
    affected: [],
    parts: [
      {
        check(undo, presence) {
          if (presence) return true;
          if (undo) return !row.inUse || 'superseded';
          return row.free || 'retired';
        },
        replay(undo) {
          if (undo) {
            const active = mask().activeSegmentIndex === segmentIndex;
            row.remove();
            if (active && row.absent) mask().activeSegmentIndex = previous;
          } else {
            row.insert();
            if (options.select !== false)
              mask().activeSegmentIndex = segmentIndex;
          }
        },
        announce: () => triggerSegmentationModified(segmentationId),
      },
    ],
  });
  return segmentIndex;
}
