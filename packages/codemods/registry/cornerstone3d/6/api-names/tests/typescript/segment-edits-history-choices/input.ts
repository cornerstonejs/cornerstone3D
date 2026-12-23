import { annotation, segmentation, utilities } from '@cornerstonejs/tools';
import { utilities as coreUtilities } from '@cornerstonejs/core';

const { DefaultHistoryMemo } = coreUtilities.HistoryMemo;
const shared = { recordHistory: true };
const quiet = { recordHistory: false };
export const forOthers = { recordHistory: true };

export function choices(id: string, recordHistory: boolean, options) {
  segmentation.addSegment(id, { label: 'Liver' }, { recordHistory: false });
  segmentation.updateSegment({ segmentationId: id, segmentIndex: 1 }, { label: 'a' }, { recordHistory });
  if (!segmentation.removeSegment(id, 1, { recordHistory: options.undoable })) return;
  utilities.segmentation.growCut.run({ segmentationId: id, segmentIndex: 1 }, quiet);
  segmentation.helpers.moveSegmentToPrivateLabelmap(id, 1, { recordHistory });
  segmentation.utilities.smoothContours(id, 1, shared);
  segmentation.utilities.decimateContours(id, 1, { ...shared, epsilon: 1 });
  // An annotation call reads this one too, and keeps the option.
  const both = { recordHistory: true };
  annotation.state.updateAnnotationData(id, { label: 'c' }, both);
  segmentation.updateSegment({ segmentationId: id, segmentIndex: 1 }, { label: 'c' }, both);
  // Another file can read this one.
  segmentation.addSegment(id, { label: 'd' }, forOthers);
  // Nothing shows what these hold.
  segmentation.addSegment(id, { label: 'b' }, options);
  segmentation.utilities.removeContourHoles(id, 1, { ...options });
}

export function load(id: string, rows, names: Map<number, string>) {
  for (const row of rows) {
    segmentation.addSegment(id, row);
  }
  rows.forEach((row) => segmentation.addSegment(id, { label: row.label }));
  names.forEach((label, segmentIndex) => {
    segmentation.updateSegment({ segmentationId: id, segmentIndex }, { label });
  });
  segmentation.addSegment(id, { label: 'one' });
}

export function ownMemo(id: string, before) {
  const done = segmentation.removeSegment(id, 1);
  DefaultHistoryMemo.push({ restoreMemo: () => before.restore() });
  return done;
}

export function unrelated(before, list: string[]) {
  list.push('a');
  DefaultHistoryMemo.push({ restoreMemo: () => before.restore() });
}
