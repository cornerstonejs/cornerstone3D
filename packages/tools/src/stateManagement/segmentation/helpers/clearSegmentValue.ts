import { createVoxelReplay } from '../../../utilities/segmentation/voxelReplay';
import { utilities } from '@cornerstonejs/core';
import {
  getEntry,
  guard,
  guardMemo,
  rejectChange,
} from '../../../display/targets';
import { getSegmentation } from '../getSegmentation';
import { triggerSegmentationDataModified } from '../triggerSegmentationEvents';
import {
  getSegmentBinding,
  getLabelmapForSegment,
} from './labelmapSegmentationState';
import {
  pixelSources,
  labelRuns,
  forEachIndex,
} from '../labelmapModel/segmentPixels';
import type { Segmentation } from '../../../types/SegmentationStateTypes';

/** Scan once before writing. A segment may use a non-identity label value and
 * may span several dimension groups. Store just runs of its committed pixels. */
export function planClear(mask: Segmentation, segmentIndex: number) {
  const binding = getSegmentBinding(mask, segmentIndex);
  const layer = getLabelmapForSegment(mask, segmentIndex);
  if (!binding || !layer) return;
  const replay = createVoxelReplay();
  const sources = pixelSources(layer);
  if (!sources) return;
  const changes = sources
    .map(({ pixels, group }) => ({
      pixels,
      group,
      runs: labelRuns(pixels, binding.labelValue),
    }))
    .filter((item) => item.runs.length);
  const modified = new Set(changes.map((item) => item.group));
  return {
    changed: !!changes.length,
    current: () => sources.every((item) => item.current()),
    apply(undo: boolean) {
      for (const { pixels, runs } of changes) {
        forEachIndex(runs, (index) =>
          replay(pixels, index, binding.labelValue, 0, undo)
        );
      }
    },
    notify() {
      for (const dimensionGroupNumber of modified) {
        triggerSegmentationDataModified(
          mask.segmentationId,
          undefined,
          segmentIndex,
          { dimensionGroupNumber }
        );
      }
    },
  };
}

/** Clear all phases without changing the segment's label, color or binding. */
export function clearSegmentValue(
  segmentationId: string,
  segmentIndex: number,
  options?: { recordHistory?: boolean }
): boolean {
  const target = { segmentationId, segmentIndex };
  const entry = getEntry(target);
  if (!guard(entry, true)) return false;
  const mask = getSegmentation(segmentationId);
  if (mask.sourceRepresentation && mask.sourceRepresentation !== 'Labelmap')
    return rejectChange('representation', target);
  const plan = planClear(mask, segmentIndex);
  if (!plan) return rejectChange('noTarget', target);
  if (!plan.changed) return false;
  plan.apply(false);
  if (options?.recordHistory) {
    utilities.HistoryMemo.DefaultHistoryMemo.push(
      guardMemo(
        {
          id: utilities.uuidv4(),
          operationType: 'labelmap',
          canRestore: () => (plan.current() ? true : 'retired'),
          restoreMemo(undo = true) {
            plan.apply(undo);
            plan.notify();
          },
        },
        [entry]
      )
    );
  }
  plan.notify();
  return true;
}
