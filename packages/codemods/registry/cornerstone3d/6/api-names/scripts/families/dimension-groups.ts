import {
  coreImportOf,
  definitionAt,
  isCoreExport,
  isStableBinding,
  referencesOf,
  staticKeyName,
  unwrap,
} from '../lib.ts';
import type { Node } from '../lib.ts';
import { noteRewritten, report } from '../rules.ts';
import type { Rules, Run } from '../rules.ts';
import { importsCornerstone } from './display-sets.ts';

/**
 * The "time point" names of 5.x and 6.0.0-beta.2 that 6.0 renames to
 * "dimension group" (lane OL1): the key `timePoints` of the result of
 * `utilities.getDynamicVolumeInfo`, the members of the voxel manager of a
 * dynamic volume that counted from 0, `ImageVolume.numTimePoints` and the
 * option `timePoint` of `VoxelManager.createScalarDynamicVolumeVoxelManager`.
 */

const INFO_FUNCTION = 'getDynamicVolumeInfo';
const OLD_KEY = 'timePoints';
const NEW_KEY = 'dimensionGroups';
const INFO_RULE = `${INFO_FUNCTION}().${OLD_KEY}`;

/**
 * The members of the voxel manager of a dynamic volume, and of a volume,
 * that 6.0 removes, with the call to use instead. A time point counted from
 * 0; a dimension group number counts from 1.
 */
const REMOVED_MEMBERS: Record<string, string> = {
  setTimePoint: 'use setDimensionGroupNumber(timePoint + 1)',
  getAtIndexAndTimePoint:
    'use getAtIndexAndDimensionGroup(index, timePoint + 1)',
  getTimePointScalarData: 'use getDimensionGroupScalarData(timePoint + 1)',
  getCurrentTimePointScalarData: 'use getCurrentDimensionGroupScalarData()',
  getCurrentTimePoint: 'use getCurrentDimensionGroupNumber() - 1',
  numTimePoints:
    'use numDimensionGroups, which a volume that is not dynamic leaves undefined where numTimePoints gave 1',
};

export const rules: Rules = {
  exports: [],
  members: [],
  keys: [
    {
      in: {
        call: 'utilities.VoxelManager.createScalarDynamicVolumeVoxelManager',
      },
      key: 'timePoint',
      remove: true,
      review:
        'the option did nothing, dimensionGroupNumber (1 by default) won; to start at that group give dimensionGroupNumber: timePoint + 1',
    },
  ],
};

/**
 * Tells whether an identifier is a `const` destructured from `utilities` of
 * the core under the name `getDynamicVolumeInfo`
 * (`const { getDynamicVolumeInfo } = utilities`).
 */
function isDestructuredFromUtilities(identifier: Node): boolean {
  const target = definitionAt(identifier)?.node;

  if (!target || !isStableBinding(target)) {
    return false;
  }

  const parent = target.parent();
  const key =
    target.kind() === 'shorthand_property_identifier_pattern'
      ? target.text()
      : parent?.kind() === 'pair_pattern' &&
          parent.field('value')?.id() === target.id()
        ? staticKeyName(parent.field('key'))
        : undefined;
  const declarator = target
    .ancestors()
    .find((ancestor) => ancestor.kind() === 'variable_declarator');
  const value = declarator?.field('value');

  return (
    key === INFO_FUNCTION &&
    declarator?.field('name')?.kind() === 'object_pattern' &&
    Boolean(value) &&
    isCoreExport(unwrap(value), 'utilities')
  );
}

/**
 * Tells whether a call calls `utilities.getDynamicVolumeInfo` of the core:
 * through `utilities`, a name destructured from it, or a named import of a
 * path of the core such as `@cornerstonejs/core/utilities`.
 */
function isInfoCall(node: Node): boolean {
  if (node.kind() !== 'call_expression') {
    return false;
  }

  const callee = unwrap(node.field('function'));

  if (callee.kind() === 'member_expression') {
    return (
      callee.field('property')?.text() === INFO_FUNCTION &&
      isCoreExport(unwrap(callee.field('object')), 'utilities')
    );
  }

  return (
    callee.kind() === 'identifier' &&
    (coreImportOf(callee, true)?.name === INFO_FUNCTION ||
      isCoreExport(callee, INFO_FUNCTION) ||
      isDestructuredFromUtilities(callee))
  );
}

/** Renames one key of a site and notes the rewrite. */
function renameKey(run: Run, node: Node, text: string): void {
  run.edits.add(node.replace(text));
  noteRewritten(run, `${INFO_RULE} -> ${NEW_KEY}`, node);
}

/**
 * Renames the key `timePoints` of an object pattern that takes the result
 * apart: a shorthand keeps its local name, a pair gets the new key. A rest
 * element, which can carry the key further, is reported.
 */
function renamePatternKey(run: Run, pattern: Node): void {
  for (const entry of pattern.children()) {
    const kind = entry.kind();
    const target =
      kind === 'object_assignment_pattern' ? entry.field('left') : entry;

    if (kind === 'rest_pattern') {
      report(
        run,
        'manual',
        `${INFO_RULE}: a rest element, its key ${OLD_KEY} is ${NEW_KEY}`,
        entry
      );
      continue;
    }

    if (
      target?.kind() === 'shorthand_property_identifier_pattern' &&
      target.text() === OLD_KEY
    ) {
      renameKey(run, target, `${NEW_KEY}: ${OLD_KEY}`);
      continue;
    }

    const key = kind === 'pair_pattern' ? entry.field('key') : undefined;

    if (key && staticKeyName(key) === OLD_KEY) {
      renameKey(run, key, key.text().replace(OLD_KEY, NEW_KEY));
    }
  }
}

/**
 * Renames the use of the result of the call at `value`: a member
 * `.timePoints`, an object pattern that takes it apart, or, for a `const`
 * that holds it, each of those uses of the `const`. A use that carries the
 * result elsewhere (an argument, a return, a property) is reported.
 */
function renameUse(run: Run, value: Node): void {
  const parent = value.parent();

  if (!parent) {
    return;
  }

  if (parent.kind() === 'parenthesized_expression') {
    renameUse(run, parent);

    return;
  }

  if (
    parent.kind() === 'member_expression' &&
    parent.field('object')?.id() === value.id()
  ) {
    const property = parent.field('property');

    if (property?.text() === OLD_KEY) {
      renameKey(run, property, NEW_KEY);
    }

    return;
  }

  if (
    parent.kind() === 'subscript_expression' &&
    parent.field('object')?.id() === value.id()
  ) {
    const index = parent.field('index');

    if (index && staticKeyName(index) === OLD_KEY) {
      renameKey(run, index, index.text().replace(OLD_KEY, NEW_KEY));
    }

    return;
  }

  if (
    parent.kind() === 'variable_declarator' &&
    parent.field('value')?.id() === value.id()
  ) {
    const name = parent.field('name');

    if (name?.kind() === 'object_pattern') {
      renamePatternKey(run, name);

      return;
    }

    if (name?.kind() === 'identifier' && isStableBinding(name)) {
      referencesOf(name)
        .filter((reference) => reference.id() !== name.id())
        .forEach((reference) => renameUse(run, reference));

      return;
    }
  }

  if (parent.kind() === 'expression_statement') {
    return;
  }

  report(
    run,
    'manual',
    `${INFO_RULE}: the result leaves the function, its key ${OLD_KEY} is ${NEW_KEY}`,
    value
  );
}

/**
 * Reports each use of a removed member of the voxel manager of a dynamic
 * volume, and of `numTimePoints` of a volume. Their receivers are values of
 * the cache that a file does not show as Cornerstone's, so nothing is
 * rewritten; the report gives the call to use, counted from 1.
 */
function reportRemovedMembers(run: Run): void {
  run.rootNode
    .findAll({ rule: { kind: 'member_expression' } })
    .forEach((member) => {
      const property = member.field('property');
      const text =
        property &&
        Object.prototype.hasOwnProperty.call(REMOVED_MEMBERS, property.text())
          ? REMOVED_MEMBERS[property.text()]
          : undefined;

      if (!property || !text) {
        return;
      }

      report(run, 'manual', `${property.text()}: ${text}`, member);
    });
}

/**
 * The rewrites of this family that no table entry says: the key
 * `timePoints` of each result of `getDynamicVolumeInfo` that the file
 * follows, and the reports of the removed members.
 */
export function rewrite(run: Run): void {
  if (!importsCornerstone(run)) {
    return;
  }

  run.rootNode
    .findAll({ rule: { kind: 'call_expression' } })
    .filter(isInfoCall)
    .forEach((call) => renameUse(run, call));
  reportRemovedMembers(run);
}
