import { utilities } from '@cornerstonejs/core';
import {
  annotationEntry,
  getEntry,
  guard,
  guardMemo,
  rejectChange,
  segmentationEntry,
} from '../../../display/targets';
import { moveAnnotation } from '../../../display/annotationStore';
import { segmentationPlace } from '../../../display/scope';
import type {
  ContourSegmentationAnnotation as Contour,
  Segmentation,
} from '../../../types';
import type { SegmentationTarget, SegmentTarget } from '../../../display/types';
import {
  editable,
  holes,
  notify,
  type ContourEditOptions,
} from './contourEdits';
import { contourDestination } from './contourDestination';

/**
 * Make holes independent contours. Omit the destination to keep the same
 * segment, or supply just a segmentation ID to create a new segment.
 * Returns the destination index, or false if nothing changed.
 */
export default function convertContourHoles({
  from,
  to = from,
  viewport,
  recordHistory,
}: ContourEditOptions & {
  from: SegmentTarget;
  to?: SegmentTarget | SegmentationTarget;
}): number | false {
  if (!editable(from, viewport)) return false;
  const same =
    from.segmentationId === to.segmentationId &&
    from.segmentIndex === to.segmentIndex;
  const source = getEntry(from);
  const destination = segmentationEntry(to.segmentationId);
  if (!destination) return rejectChange('noTarget', to, viewport);
  const frame = segmentationPlace(
    destination.data() as Segmentation
  ).FrameOfReferenceUID;
  const changes = holes(from, viewport)
    .filter((item) => !same || !!item.parentAnnotationUID)
    .map((annotation) => {
      const entry = annotationEntry(annotation.annotationUID);
      const parent = entry.parent;
      const root = parent.target.annotationUID
        ? (parent.data() as Contour)
        : undefined;
      return {
        annotation,
        entry,
        parent,
        root,
        position: root?.childAnnotationUIDs?.indexOf(annotation.annotationUID),
      };
    });
  if (!changes.length || !changes.every((item) => guard(item.entry, true)))
    return false;
  if (
    frame &&
    changes.some(
      ({ annotation }) =>
        annotation.metadata.FrameOfReferenceUID &&
        annotation.metadata.FrameOfReferenceUID !== frame
    )
  ) {
    return rejectChange('frameOfReference', to, viewport);
  }
  const output = contourDestination(to, viewport);
  if (!output) return false;
  const moved = new Set(changes.map((item) => item.entry));
  const apply = (undo: boolean) => {
    const ordered = undo
      ? [...changes].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      : changes;
    for (const { annotation, entry, parent, root, position } of ordered) {
      const uid = annotation.annotationUID;
      if (root) {
        if (undo) root.childAnnotationUIDs.splice(position, 0, uid);
        else
          root.childAnnotationUIDs.splice(
            root.childAnnotationUIDs.indexOf(uid),
            1
          );
        root.invalidated = true;
      }
      annotation.parentAnnotationUID = undo ? root?.annotationUID : undefined;
      const owner = undo ? parent : output.entry;
      moveAnnotation(entry, owner);
    }
  };
  const publish = () => {
    output.changed();
    notify(
      from,
      changes.map((item) => item.annotation)
    );
    if (!same) notify(output.target);
  };
  apply(false);
  if (recordHistory) {
    utilities.HistoryMemo.DefaultHistoryMemo.push(
      guardMemo(
        {
          id: source.key,
          operationType: 'annotation',
          canRestore(undo) {
            if (
              changes.some(
                ({ entry, parent }) =>
                  entry.parent !== (undo ? output.entry : parent)
              )
            )
              return 'retired';
            if (
              undo &&
              output.created &&
              [...output.entry.children].some((child) => !moved.has(child))
            )
              return 'retired';
            return output.canRestore(undo);
          },
          restoreMemo(undo = true) {
            if (!undo) output.restore();
            apply(undo);
            if (undo) output.remove();
            publish();
          },
        },
        [
          source,
          destination,
          ...(output.created ? [] : [output.entry]),
          ...changes.flatMap((item) => [item.entry, item.parent]),
        ]
      )
    );
  }
  publish();
  return output.target.segmentIndex;
}
