import { outsideBatch } from '../stateManagement/batch';
import { utilities } from '@cornerstonejs/core';
import { guardMemo, type Entry } from '../stateManagement/records';

const { deepClone, deepEqual } = utilities;

type Fields = Map<string, unknown>;
type Change = { key: string; before: unknown; after: unknown; added: boolean };

// History creates a fresh presence map for each dry run of a group. Keep
// its proposed field values for the duration of that check only. Two steps
// may edit one label, or use different APIs to edit the same annotation.
const checks = new WeakMap<Map<object, boolean>, Map<Entry, Fields>>();

export function projectedFields(entry: Entry, presence?: Map<object, boolean>) {
  if (!presence) return;
  let values = checks.get(presence);
  if (!values) checks.set(presence, (values = new Map()));
  let fields = values.get(entry);
  if (!fields) values.set(entry, (fields = new Map()));
  return fields;
}

/** A step owns only the changed fields that still have the expected value.
 * A newer edit outside history wins in both directions. */
export function editFields(
  entry: Entry,
  current: () => object,
  patch: object,
  recordHistory: boolean,
  notify: (replay: boolean) => void
): boolean {
  outsideBatch();
  const target = current();
  let changes: Change[] = [];
  for (const key of Object.keys(patch)) {
    if (!deepEqual(target[key], patch[key])) {
      changes.push({
        key,
        before: recordHistory ? deepClone(target[key]) : undefined,
        after: deepClone(patch[key]),
        added: !Object.hasOwn(target, key),
      });
    }
  }
  if (!changes.length) return false;

  function matching(undo: boolean, presence?: Map<object, boolean>) {
    // A previous member of this group can restore a removed segment.
    // Until then the original object holds the values that will return.
    const data = current() ?? target;
    const fields = projectedFields(entry, presence);
    return changes.filter(({ key, before, after }) => {
      const value = fields?.has(key) ? fields.get(key) : data[key];
      if (!deepEqual(value, undo ? after : before)) return false;
      fields?.set(key, undo ? before : after);
      return true;
    });
  }

  function apply(undo: boolean) {
    const data = current();
    for (const { key, added, before, after } of changes) {
      if (undo && added) delete data[key];
      else data[key] = deepClone(undo ? before : after);
    }
  }

  apply(false);
  if (recordHistory) {
    const { annotationUID } = entry.target;
    utilities.HistoryMemo.DefaultHistoryMemo.push(
      guardMemo(
        {
          id: annotationUID ?? entry.key,
          operationType: annotationUID ? 'annotation' : 'segment',
          canRestore: (undo, presence) =>
            matching(undo, presence).length ? true : 'retired',
          restoreMemo(undo = true) {
            changes = matching(undo);
            if (!changes.length) return;
            apply(undo);
            notify(true);
          },
        },
        [entry]
      )
    );
  }
  notify(false);
  return true;
}
