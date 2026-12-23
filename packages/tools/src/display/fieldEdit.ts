import { utilities } from '@cornerstonejs/core';
import type { Cause } from '../stateManagement/annotation/eventCause';
import { outsideBatch } from '../stateManagement/batchScope';
import {
  performEdit,
  type EditPart,
  type Presence,
} from '../stateManagement/editHistory';
import type { Entry } from '../stateManagement/records';

const { deepClone, deepEqual } = utilities;

/** What an edit changed in one stored item. */
export type Change = {
  /** The parts that still have the value which the step left there. */
  remaining(undo: boolean, presence?: Presence): readonly unknown[];
  /** Put them back. Returns whether there was any. */
  restore(undo: boolean): boolean;
};

type Tell = (undo: boolean, first?: boolean, cause?: Cause) => void;

/** Undo and Redo of changes in one item. A newer edit outside history wins in
 * both directions, and the others still replay. `tell` runs only when the edit
 * or its replay changed something. */
export function changePart(
  changes: readonly Change[],
  apply: () => void,
  tell: Tell
): Omit<EditPart, 'announce'> & { announce: Tell } {
  let changed = false;
  return {
    // In a group the members before this one can still change the same values.
    // Such a step looks replaced here, and history asks again in its turn.
    check: (undo, presence) =>
      changes.some((change) => change.remaining(undo, presence).length > 0) ||
      'superseded',
    replay(undo, first) {
      if (first && !undo) {
        apply();
        changed = true;
      } else
        changed = changes.filter((change) => change.restore(undo)).length > 0;
    },
    announce(undo, first, cause) {
      if (changed) tell(undo, first, cause);
    },
  };
}

export type Field = {
  /** Where the value is in the item. */
  path: readonly string[];
  before: unknown;
  after: unknown;
  /** The edit added the key, or removed it. */
  added?: boolean;
  removed?: boolean;
  /** What counts as untouched. The default is an equal value. */
  same?(a: unknown, b: unknown): boolean;
};

const holderOf = (data: object, path: readonly string[]) =>
  path.slice(0, -1).reduce((value, key) => value?.[key], data);

/** Several values in one item. */
export function fieldsChange(
  current: () => object,
  fields: readonly Field[]
): Change {
  // A previous member of a group can restore a removed segment. Until then
  // the original object holds the values that will return.
  const original = current();
  let open = fields;
  const remaining = (undo: boolean) =>
    open.filter(({ path, before, after, same = deepEqual }) => {
      const holder = holderOf(current() ?? original, path);
      return !!holder && same(holder[path.at(-1)], undo ? after : before);
    });
  return {
    remaining,
    restore(undo) {
      // Drop each conflict in both directions, only on actual traversal.
      open = remaining(undo);
      for (const { path, before, after, added, removed } of open) {
        const holder = holderOf(current(), path);
        const key = path.at(-1);
        if (undo ? added : removed) delete holder[key];
        else holder[key] = deepClone(undo ? before : after);
      }
      return open.length > 0;
    },
  };
}

/** Replace fields of one item, as one step when `record` is set. */
export function editFields(
  entry: Entry,
  current: () => object,
  patch: object,
  record: boolean | undefined,
  tell: Tell
): boolean {
  outsideBatch();
  const target = current();
  const fields = Object.keys(patch)
    .filter((key) => !deepEqual(target[key], patch[key]))
    .map(
      (key): Field => ({
        path: [key],
        before: record ? deepClone(target[key]) : undefined,
        after: deepClone(patch[key]),
        added: !Object.hasOwn(target, key),
      })
    );
  if (!fields.length) return false;
  const { annotationUID } = entry.target;
  const apply = () => {
    for (const { path, after } of fields) current()[path[0]] = deepClone(after);
  };
  performEdit(
    {
      id: annotationUID ?? entry.key,
      operationType: annotationUID ? 'annotation' : 'segment',
      affected: [entry],
      parts: [changePart([fieldsChange(current, fields)], apply, tell)],
    },
    !!record
  );
  return true;
}
