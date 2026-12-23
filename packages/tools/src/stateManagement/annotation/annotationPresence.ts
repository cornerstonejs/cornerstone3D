import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import type { EditPart } from '../editHistory';
import {
  annotationEntry,
  canReattach,
  dependOn,
  isCurrent,
  protectedBy,
  rejectChange,
  type Entry,
} from '../records';
import { keepForUndo, restoreAnnotationEntry } from '../annotationStore';
import { detachRecords } from './removeRecords';
import {
  isAnnotationSelected,
  setAnnotationSelected,
} from './annotationSelection';
import type { Cause } from './eventCause';
import { triggerAnnotationAddedForFOR } from './helpers/state';

export type PresencePart = Omit<EditPart, 'announce'> & {
  readonly entries: ReadonlySet<Entry>;
  announce(undo: boolean, first?: boolean, cause?: Cause): void;
};

/** Families that an edit adds or removes. A child never outlives its parent.
 * Register or remove every member before anybody hears of one. */
export function presencePart(
  records: Annotation[],
  creating: boolean,
  returningParent?: Entry
): PresencePart {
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
  let tellRemoved: ReturnType<typeof detachRecords>;
  return {
    entries: items,
    check(undo, presence) {
      for (const item of items) {
        // An earlier member of the group can bring what this one takes away.
        if (
          undo === creating
            ? !(presence?.get(item) ?? isCurrent(item))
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
    replay(undo) {
      if (undo === creating) {
        selected.clear();
        for (const item of items)
          if (isAnnotationSelected(item.target.annotationUID))
            selected.add(item);
        tellRemoved = detachRecords(
          roots.map((item) => item.data() as Annotation)
        );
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
    },
    announce(undo, _first, cause = 'settled') {
      if (undo === creating) return tellRemoved?.(cause);
      for (const item of items)
        triggerAnnotationAddedForFOR(item.data() as Annotation);
      for (const item of selected)
        setAnnotationSelected(item.target.annotationUID, true, true);
    },
  };
}

/** The same as an entry of the history, for the producers that have no other
 * part in their step. */
export function annotationPresence(
  records: Annotation[],
  creating: boolean,
  returningParent?: Entry
): Types.Memo {
  const part = presencePart(records, creating, returningParent);
  return dependOn<Types.Memo>(
    {
      id: records[0].annotationUID,
      operationType: 'annotation',
      canRestore: part.check,
      onBlocked: () =>
        rejectChange(
          'readOnly',
          records[0] && { annotationUID: records[0].annotationUID }
        ),
      restoreMemo: (undo = true) => part.replay(undo),
      onRestored: (undo) => part.announce(undo),
    },
    part.entries
  );
}
