import { dependOn } from '../records';
import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import {
  annotationEntry,
  canReattach,
  isCurrent,
  protectedBy,
  rejectChange,
} from '../records';
import type { Entry } from '../records';
import { keepForUndo, restoreAnnotationEntry } from '../annotationStore';
import { removeRecords } from './removeRecords';
import {
  isAnnotationSelected,
  setAnnotationSelected,
} from './annotationSelection';
import { triggerAnnotationAddedForFOR } from './helpers/state';

/** A hole never outlives its parent. Capture a family as one history operation
 * and register every member before notifying observers. */
export function annotationPresence(
  records: Annotation[],
  creating: boolean,
  returningParent?: Entry
): Types.Memo {
  const items = new Set<Entry>();
  const selected = new Set<Entry>();
  function visit(entry: Entry) {
    if (!entry || items.has(entry)) return;
    items.add(entry);
    keepForUndo(entry);
    if (isAnnotationSelected(entry.target.annotationUID)) selected.add(entry);
    for (const child of entry.children)
      if (child.target.annotationUID) visit(child);
  }
  const entries = records.map((record) =>
    annotationEntry(record.annotationUID)
  );
  const roots = entries.filter(
    (entry) => entry && !entries.includes(entry.parent)
  );
  roots.forEach(visit);
  const positions = new Map(
    roots.map((root) => [
      root,
      root.parent?.target.annotationUID
        ? (root.parent.data() as Annotation).childAnnotationUIDs?.indexOf(
            root.target.annotationUID
          )
        : -1,
    ])
  );
  const parents = new Map([...items].map((item) => [item, item.parent]));
  const returning = new Set(items);
  if (returningParent) returning.add(returningParent);
  return dependOn<Types.Memo>(
    {
      id: records[0].annotationUID,
      operationType: 'annotation',
      canRestore: (undo, presence) => {
        for (const item of items) {
          if (
            undo === creating
              ? !isCurrent(item)
              : !canReattach(item, returning, presence)
          )
            return 'retired';
          if (item.parent !== parents.get(item)) return 'retired';
          // A child linked later is outside this operation. Removing the old
          // parent would otherwise delete a record whose access we never checked.
          if (
            undo === creating &&
            [...item.children].some(
              (child) => !items.has(child) && presence?.get(child) !== false
            )
          )
            return 'retired';
        }
        if (presence)
          for (const item of items) presence.set(item, undo !== creating);
        return ![...items].some((item) => protectedBy(item, 'readOnly'));
      },
      onBlocked: () =>
        rejectChange(
          'readOnly',
          records[0] && { annotationUID: records[0].annotationUID }
        ),
      restoreMemo: (undo = true) => {
        if (undo === creating) {
          selected.clear();
          for (const item of items) {
            if (isAnnotationSelected(item.target.annotationUID))
              selected.add(item);
          }
          removeRecords(roots.map((item) => item.data() as Annotation));
          return;
        }
        for (const item of items) {
          restoreAnnotationEntry(item);
          const index = positions.get(item);
          if (index >= 0) {
            const parent = item.parent.data() as Annotation;
            parent.childAnnotationUIDs.splice(
              index,
              0,
              item.target.annotationUID
            );
            parent.invalidated = true;
          }
        }
        for (const item of items)
          triggerAnnotationAddedForFOR(item.data() as Annotation);
        for (const item of selected)
          setAnnotationSelected(item.target.annotationUID, true, true);
      },
    },
    items
  );
}
