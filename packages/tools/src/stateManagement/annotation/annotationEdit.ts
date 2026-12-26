import { getEnabledElement, type Types } from '@cornerstonejs/core';
import { showReplayed } from '../../display/replayedView';
import { canContinueEdit } from '../../display/settings';
import { afterRelease } from '../../eventListeners/pointerState';
import type AnnotationTool from '../../tools/base/AnnotationTool';
import type { Annotation } from '../../types/AnnotationTypes';
import { validRegion } from '../../utilities/contours/region';
import { memoOf, performEdit, type EditPart } from '../editHistory';
import {
  annotationEntry,
  dependOn,
  isCurrent,
  onAccessChange,
  onDetach,
  type Entry,
} from '../records';
import { invalidateAnnotation } from './annotationIndex';
import { presencePart } from './annotationPresence';
import { captureShape, shapePart, type ShapeChange } from './annotationShape';
import { DerivedContours } from './derivedContours';
import { beginGesture, endGesture } from './eventCause';
import { reportModified } from './helpers/state';

/** On Undo and Redo show the slice of the annotation first. Never navigate a
 * replacement viewport which happens to reuse the ID. */
export function shownOnReplay(
  part: EditPart,
  annotation: Annotation,
  viewport?: Types.IViewport
): EditPart {
  if (!viewport) return part;
  const live = () => getEnabledElement(viewport.element)?.viewport === viewport;
  return {
    check: part.check,
    replay: part.replay,
    announce(undo, first) {
      if (
        !first &&
        live() &&
        viewport.isReferenceViewable(annotation.metadata, {
          withNavigation: true,
          withOrientation: true,
        })
      ) {
        showReplayed(viewport, annotation.metadata);
      }
      part.announce?.(undo, first);
      if (!first && live()) viewport.render();
    },
  };
}

// If the panel deletes a row during a drag, release that tool immediately.
// A subsequent undo of the deletion must restore its pre-drag geometry.
type ActiveEdit = { viewport?: Types.IViewport; stop: () => void };
const activeEdits = new Map<Entry, ActiveEdit>();
onDetach((entry) => activeEdits.get(entry)?.stop());
onAccessChange(() => {
  for (const [entry, edit] of activeEdits) {
    if (!canContinueEdit(edit.viewport, entry)) edit.stop();
  }
});

/** Handles can lose access between pointer down and the first move. Keep
 * this guard until the tool takes a snapshot or the pointer is released. */
export function watchHandle(
  element: HTMLDivElement,
  annotation: Annotation,
  tool: AnnotationTool
) {
  const entry = annotationEntry(annotation.annotationUID);
  if (!entry || activeEdits.has(entry)) return;
  const release = () => {
    if (activeEdits.get(entry) === edit) activeEdits.delete(entry);
  };
  const edit = {
    viewport: getEnabledElement(element)?.viewport,
    stop() {
      release();
      if (tool.editData?.annotation === annotation) tool.cancel(element);
    },
  };
  activeEdits.set(entry, edit);
  afterRelease(release);
}

/** Change the shape of a stored annotation at once, as one step unless
 * `record` is false. */
export function editAnnotation(
  entry: Entry,
  {
    apply,
    announce,
    viewport,
    record: recorded,
  }: {
    apply(): void;
    /** Runs after the event of the edit, of Undo and of Redo. */
    announce?(): void;
    viewport?: Types.IViewport;
    record?: boolean;
  }
) {
  const record = entry.data() as Annotation;
  const shape = shapePart([captureShape(entry)], { apply, viewport });
  performEdit(
    {
      id: record.annotationUID,
      operationType: 'annotation',
      affected: [entry],
      parts: [
        shownOnReplay(
          {
            ...shape,
            announce(undo, first) {
              if (first) {
                invalidateAnnotation(record);
                reportModified(record, viewport?.element);
              } else shape.announce(undo);
              announce?.();
            },
          },
          record,
          viewport
        ),
      ],
    },
    recorded
  );
}

/** The last event of a gesture can still change the data or replace a contour.
 * Wait for it before sealing the step. No step for a rejected or empty gesture. */
export function pendingAnnotationEdit(
  entry: Entry,
  viewport?: Types.IViewport,
  creating = false,
  interrupt?: () => void
): Types.Memo {
  const record = entry.data() as Annotation;
  const changes: ShapeChange[] = [];
  function visit(item: Entry) {
    changes.push(captureShape(item));
    for (const child of item.children)
      if (child.target.annotationUID) visit(child);
  }
  if (!creating) visit(entry);
  // Interpolation follows a contour while it is dragged.
  const derived = record.data.segmentation
    ? new DerivedContours(() => [record])
    : undefined;
  if (derived) beginGesture(entry, derived);
  let finished = false;
  function release() {
    if (derived) endGesture(entry, derived);
    for (const change of changes)
      if (activeEdits.get(change.entry)?.stop === stop)
        activeEdits.delete(change.entry);
  }
  function rollBack() {
    // Restore the entire shape, including holes, before informing panels.
    const element = viewport?.isDestroyed ? undefined : viewport?.element;
    const rolledBack = changes.filter((change) => change.rollback());
    derived?.cancel();
    for (const change of rolledBack)
      if (isCurrent(change.entry))
        reportModified(change.record, element, undefined, 'settled');
  }
  function stop() {
    release();
    finished = true;
    interrupt();
    rollBack();
  }
  if (interrupt)
    for (const change of changes)
      activeEdits.set(change.entry, { viewport, stop });

  /** The finished gesture, or nothing when it changed nothing. */
  function finish(): { part: EditPart; entries: Iterable<Entry> } | undefined {
    if (creating) {
      const part = presencePart([record], true);
      return { part, entries: part.entries };
    }
    if (record.data.contour?.holes?.length && !validRegion(record)) {
      rollBack();
      return;
    }
    const edited = changes.filter((change) => change.finish());
    if (edited.length)
      return {
        part: shapePart(edited, { viewport }),
        entries: edited.map((change) => change.entry),
      };
    derived?.cancel();
  }
  const memo: Types.Memo = {
    id: record.annotationUID,
    operationType: 'annotation',
    commitMemo() {
      if (finished || !isCurrent(entry)) return false;
      release();
      finished = true;
      const result = finish();
      changes.length = 0;
      if (!result) return false;
      const { part, entries } = result;
      memoOf(
        {
          id: record.annotationUID,
          operationType: 'annotation',
          affected: [],
          owned: () => entries,
          parts: [
            shownOnReplay(
              derived?.joined(part, { notify: true }) ?? part,
              record,
              viewport
            ),
          ],
        },
        memo
      );
      return true;
    },
    canRestore: () => 'retired',
    restoreMemo(undo) {
      if (!finished && memo.commitMemo()) memo.restoreMemo(undo);
    },
  };
  return dependOn(
    memo,
    changes.map((change) => change.entry)
  );
}
