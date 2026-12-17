import type { Types } from '@cornerstonejs/core';
import { validRegion } from '../contours/region';
import { utilities } from '@cornerstonejs/core';
import type {
  ContourSegmentationAnnotation as Contour,
  Segment,
} from '../../types';
import type { SegmentTarget } from '../../display/types';
import {
  annotationEntry,
  guard,
  rejectChange,
  dependOn,
  protectedBy,
  isCurrent,
} from '../../stateManagement/records';
import { addAnnotations } from '../../stateManagement/annotation/annotationState';
import { annotationPresence } from '../../stateManagement/annotation/annotationPresence';
import { removeRecords } from '../../stateManagement/annotation/removeRecords';
import { contourDestination } from '../../stateManagement/segmentation/utilities/contourDestination';
import {
  notify,
  type ContourEditOptions,
} from '../../stateManagement/segmentation/utilities/contourEdits';

export type RegionChange = {
  annotation: Contour;
  contour: Contour['data']['contour'];
};
type Options = ContourEditOptions & Partial<Pick<Segment, 'label' | 'color'>>;

/** Commit a planned replacement as one history item. Restoring a newly
 * created row must precede restoring its annotations, including holes. */
export function replaceContours(
  target: SegmentTarget,
  removed: Contour[],
  added: Contour[],
  options: Options,
  updated: RegionChange[] = []
) {
  if (!removed.length && !added.length && !updated.length) return false;
  const inputs = [...removed, ...updated.map((item) => item.annotation)];
  const sources = new Map<string, SegmentTarget>();
  const affected = inputs.map((item) => annotationEntry(item.annotationUID));
  if (
    !inputs.every(
      (item, i) => affected[i]?.data() === item && guard(affected[i], true)
    ) ||
    !updated.every(({ annotation, contour }) =>
      validRegion(annotation, contour)
    ) ||
    !added.every((item) => validRegion(item))
  )
    return false;
  for (const item of inputs) {
    const source = item.data.segmentation;
    if (
      source.segmentationId !== target.segmentationId ||
      source.segmentIndex !== target.segmentIndex
    )
      sources.set(
        JSON.stringify([source.segmentationId, source.segmentIndex]),
        source
      );
  }
  // Preserve identity for unambiguous edits. Compare geometry independently
  // of labels, text box positions and caches when replaying this operation.
  const edits = updated.map(({ annotation, contour }) => ({
    annotation,
    owner: annotationEntry(annotation.annotationUID),
    previous: utilities.deepClone(annotation.data.contour),
    next: utilities.deepClone(contour),
  }));
  const write = (undo: boolean) => {
    for (const edit of edits)
      edit.annotation.data.contour = utilities.deepClone(
        undo ? edit.previous : edit.next
      );
  };
  const destination = contourDestination(target, options.viewport, options);
  if (!destination) return false;
  const { entry, created } = destination;
  const segment = () => entry.data() as Segment;
  const before = { label: segment().label, color: segment().color };
  const after = {
    label: options.label ?? before.label,
    color: options.color ?? before.color,
  };
  const update = (undo: boolean) => {
    const properties = undo ? before : after;
    if (!undo || !created) {
      if (options.label !== undefined) segment().label = properties.label;
      if (options.color !== undefined) segment().color = properties.color;
      segment().cachedStats = {};
    }
    destination.changed();
    const changed = updated.map((item) => item.annotation);
    const forTarget = (t: SegmentTarget) =>
      changed.filter(
        (item) =>
          item.data.segmentation.segmentationId === t.segmentationId &&
          item.data.segmentation.segmentIndex === t.segmentIndex
      );
    notify(target, forTarget(target));
    for (const source of sources.values()) notify(source, forTarget(source));
  };
  const old =
    options.recordHistory && removed.length
      ? annotationPresence(removed, false)
      : undefined;
  if (
    added.length &&
    !addAnnotations(added, {
      collectionId: entry.collectionId,
      viewport: options.viewport,
    }).length
  ) {
    destination.remove();
    return false;
  }
  write(false);
  if (removed.length) removeRecords(removed);
  if (options.recordHistory) {
    const next = added.length
      ? annotationPresence(added, true, created ? entry : undefined)
      : undefined;
    const newRoots = new Set(
      added.map((item) => annotationEntry(item.annotationUID))
    );
    utilities.HistoryMemo.DefaultHistoryMemo.push(
      dependOn<Types.Memo>(
        {
          id: entry.key,
          operationType: 'annotation',
          canRestore(undo, presence) {
            const status = destination.canRestore(undo);
            if (status !== true) return status;
            if (
              undo &&
              created &&
              [...entry.children].some((child) => !newRoots.has(child))
            )
              return 'retired';
            for (const { annotation, owner, previous, next } of edits) {
              if (
                !isCurrent(owner) ||
                !utilities.deepEqual(
                  annotation.data.contour,
                  undo ? next : previous
                )
              )
                return 'retired';
              if (protectedBy(owner, 'readOnly')) return false;
            }
            const removal = old?.canRestore(undo, presence) ?? true;
            return removal === true
              ? (next?.canRestore(undo, presence) ?? true)
              : removal;
          },
          onBlocked: () => rejectChange('readOnly', target),
          restoreMemo(undo = true) {
            write(undo);
            if (undo) {
              next?.restoreMemo(true);
              old?.restoreMemo(true);
              destination.remove();
            } else {
              destination.restore();
              old?.restoreMemo(false);
              next?.restoreMemo(false);
            }
            update(undo);
          },
        },
        [entry, ...affected, ...newRoots]
      )
    );
  }
  update(false);
  return target.segmentIndex;
}
