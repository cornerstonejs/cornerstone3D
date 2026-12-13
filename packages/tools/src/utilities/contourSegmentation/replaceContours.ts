import { utilities } from '@cornerstonejs/core';
import type {
  ContourSegmentationAnnotation as Contour,
  Segment,
} from '../../types';
import type { SegmentTarget } from '../../display/types';
import { annotationEntry, guard, rejectChange } from '../../display/targets';
import { addAnnotations } from '../../stateManagement/annotation/annotationState';
import { annotationPresence } from '../../stateManagement/annotation/annotationPresence';
import { removeRecords } from '../../stateManagement/annotation/removeRecords';
import { contourDestination } from '../../stateManagement/segmentation/utilities/contourDestination';
import {
  notify,
  type ContourEditOptions,
} from '../../stateManagement/segmentation/utilities/contourEdits';

type Options = ContourEditOptions & Partial<Pick<Segment, 'label' | 'color'>>;

/** Commit a planned replacement as one history item. Restoring a newly
 * created row must precede restoring its annotations, including holes. */
export function replaceContours(
  target: SegmentTarget,
  removed: Contour[],
  added: Contour[],
  options: Options
) {
  if (!removed.length && !added.length) return false;
  if (
    !removed.every((annotation) =>
      guard(annotationEntry(annotation.annotationUID), true)
    )
  )
    return false;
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
    notify(target);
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
  if (removed.length) removeRecords(removed);
  if (options.recordHistory) {
    const next = added.length
      ? annotationPresence(added, true, created ? entry : undefined)
      : undefined;
    const newRoots = new Set(
      added.map((item) => annotationEntry(item.annotationUID))
    );
    utilities.HistoryMemo.DefaultHistoryMemo.push({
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
        const removal = old?.canRestore(undo, presence) ?? true;
        return removal === true
          ? (next?.canRestore(undo, presence) ?? true)
          : removal;
      },
      onBlocked: () => rejectChange('readOnly', target),
      restoreMemo(undo = true) {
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
    });
  }
  update(false);
  return target.segmentIndex;
}
