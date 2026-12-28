import { CORE_PACKAGE, importSource } from '../lib.ts';
import type { Node } from '../lib.ts';
import {
  entryOf,
  importOf,
  noteRewritten,
  objectAtPath,
  pathOf,
  placeObjects,
  report,
} from '../rules.ts';
import type { KeyPlace, KeyRule, Rules, Run } from '../rules.ts';
import { importsCornerstone } from './display-sets.ts';
import { rewriteModulePaths } from './generic-names.ts';
import type { MovedModules } from './generic-names.ts';

const TOOLS_PACKAGE = '@cornerstonejs/tools';

/** The 5.x key of the configuration and its name in 6.0. */
const OLD_KEY = 'strictZSpacingForVolumeViewport';
const NEW_KEY = 'strictSliceSpacing';

/** The places where an object literal is a configuration of the core. */
const CONFIGURATION_PLACES: KeyPlace[] = [
  { call: 'init', argument: 0 },
  { call: 'setConfiguration', argument: 0 },
  { type: 'Cornerstone3DConfig' },
];

/** The text of a site of the 5.x key outside a configuration. */
const OLD_KEY_TEXT = `its name in 6.0 is rendering.${NEW_KEY}; init and setConfiguration still read the 5.x name when the new one is not given, and getConfiguration() holds only the new one`;

/** The text of a key of a configuration that the step does not rename. */
const BOTH_KEYS_TEXT = `rendering.${NEW_KEY} wins over the 5.x key, also when it is false: keep the value you mean in ${NEW_KEY} and delete the 5.x key`;

/**
 * Names of 5.x that named a viewport class of 5.x, renamed in 6.0 (the
 * functions answer for every planar viewport). 6.x keeps each 5.x name as a
 * deprecated alias of the same function and the 5.x key as a deprecated
 * key, so a site that the step leaves still works:
 *
 * - `utilities.getCurrentVolumeViewportSlice` of the core is
 *   `utilities.getCurrentSliceData`
 * - `utilities.getVolumeViewportsContainingSameVolumes` of the core is
 *   `utilities.getViewportsWithSameVolumes`
 * - `utilities.getClosestImageIdForStackViewport` of the tools is
 *   `utilities.getClosestSourceImageId`
 * - the key `rendering.strictZSpacingForVolumeViewport` of the configuration
 *   is `rendering.strictSliceSpacing`
 */
export const rules: Rules = {
  exports: [
    {
      namespace: 'utilities',
      name: 'getCurrentVolumeViewportSlice',
      to: 'getCurrentSliceData',
    },
    {
      namespace: 'utilities',
      name: 'getVolumeViewportsContainingSameVolumes',
      to: 'getViewportsWithSameVolumes',
    },
    {
      package: TOOLS_PACKAGE,
      namespace: 'utilities',
      name: 'getClosestImageIdForStackViewport',
      to: 'getClosestSourceImageId',
    },
  ],
  members: [],
  keys: CONFIGURATION_PLACES.map(
    (place): KeyRule => ({
      in: place,
      key: `rendering.${OLD_KEY}`,
      to: NEW_KEY,
      manual: BOTH_KEYS_TEXT,
    })
  ),
};

/** The modules of the entry point `utilities/*` of the core that 6.0 renamed. */
const MOVED_MODULES: MovedModules = {
  [`${CORE_PACKAGE}/utilities/getCurrentVolumeViewportSlice`]: {
    to: `${CORE_PACKAGE}/utilities/getCurrentSliceData`,
    names: { getCurrentVolumeViewportSlice: 'getCurrentSliceData' },
  },
  [`${CORE_PACKAGE}/utilities/getVolumeViewportsContainingSameVolumes`]: {
    to: `${CORE_PACKAGE}/utilities/getViewportsWithSameVolumes`,
    names: {},
  },
};

/** The renamed names of a module whose path stays, by the path. */
const RENAMED_NAMES: Record<string, Record<string, string>> = {
  [`${CORE_PACKAGE}/utilities`]: {
    getCurrentVolumeViewportSlice: 'getCurrentSliceData',
    getVolumeViewportsContainingSameVolumes: 'getViewportsWithSameVolumes',
  },
  [`${TOOLS_PACKAGE}/utilities`]: {
    getClosestImageIdForStackViewport: 'getClosestSourceImageId',
  },
  [`${TOOLS_PACKAGE}/utilities/annotationHydration`]: {
    getClosestImageIdForStackViewport: 'getClosestSourceImageId',
  },
};

/** The names that a module of `RENAMED_NAMES` renames, by its import statement. */
function renamedNamesOf(statement: Node): Record<string, string> | undefined {
  return RENAMED_NAMES[(importSource(statement) ?? '').replace(/\.js$/, '')];
}

/**
 * Renames each renamed name in an import or a re-export of a module whose
 * path stays (`@cornerstonejs/core/utilities`), keeping its local or public
 * name through `as`, and each member access of such a name on a namespace
 * import of the module.
 */
function rewriteRenamedNames(run: Run): void {
  for (const statement of run.rootNode.findAll({
    rule: { any: [{ kind: 'import_statement' }, { kind: 'export_statement' }] },
  })) {
    const names = renamedNamesOf(statement);

    if (!names) {
      continue;
    }

    for (const specifier of statement.findAll({
      rule: {
        any: [{ kind: 'import_specifier' }, { kind: 'export_specifier' }],
      },
    })) {
      const nameNode = specifier.field('name');
      const name = nameNode?.text() ?? '';
      const to = names[name];

      if (!nameNode || !to) {
        continue;
      }

      run.edits.add(
        nameNode.replace(specifier.field('alias') ? to : `${to} as ${name}`)
      );
      noteRewritten(run, `${name}: ${to}`, nameNode);
    }
  }

  for (const access of run.rootNode.findAll({
    rule: { kind: 'member_expression' },
  })) {
    const object = access.field('object');
    const property = access.field('property');
    const imported =
      object?.kind() === 'identifier' ? importOf(object) : undefined;
    const statement = imported?.specifier
      .ancestors()
      .find((ancestor) => ancestor.kind() === 'import_statement');
    const to =
      imported && imported.name === undefined && statement
        ? renamedNamesOf(statement)?.[property?.text() ?? '']
        : undefined;

    if (property && to) {
      run.edits.add(property.replace(to));
      noteRewritten(run, `${property.text()}: ${to}`, property);
    }
  }
}

/**
 * The start of the key of each entry `rendering.strictZSpacingForVolumeViewport`
 * that the key rules of this family reach.
 */
function reachedKeys(run: Run): Set<number> {
  const reached = new Set<number>();

  for (const place of CONFIGURATION_PLACES) {
    for (const { object } of placeObjects(run, place)) {
      const holder = objectAtPath(object, ['rendering']);
      const found = holder ? entryOf(holder, OLD_KEY) : undefined;

      if (found) {
        reached.add(found.keyNode.range().start.index);
      }
    }
  }

  return reached;
}

/**
 * Reports each other site of the 5.x key in a file that imports
 * Cornerstone: a key of an object literal that the file does not give to
 * `init` or `setConfiguration` of the core, or type as `Cornerstone3DConfig`,
 * and a read or a write of the key, which `getConfiguration()` no longer
 * holds.
 */
function reportOldKey(run: Run): void {
  if (!run.rootNode.text().includes(OLD_KEY) || !importsCornerstone(run)) {
    return;
  }

  const reached = reachedKeys(run);
  const label = `rendering.${OLD_KEY}`;

  for (const node of run.rootNode.findAll({
    rule: {
      any: [
        { kind: 'pair', has: { field: 'key', regex: OLD_KEY } },
        { kind: 'shorthand_property_identifier', regex: `^${OLD_KEY}$` },
        {
          kind: 'member_expression',
          has: { field: 'property', regex: `^${OLD_KEY}$` },
        },
        {
          kind: 'subscript_expression',
          has: { field: 'index', regex: OLD_KEY },
        },
      ],
    },
  })) {
    const kind = node.kind();
    const keyNode =
      kind === 'pair'
        ? node.field('key')
        : kind === 'member_expression'
          ? node.field('property')
          : kind === 'subscript_expression'
            ? node.field('index')
            : node;
    const key = keyNode?.text().replace(/^['"`]|['"`]$/g, '');

    if (
      !keyNode ||
      key !== OLD_KEY ||
      reached.has(keyNode.range().start.index) ||
      run.handled.has(keyNode.range().start.index)
    ) {
      continue;
    }

    report(run, 'manual', `${label}: ${OLD_KEY_TEXT}`, keyNode);
  }
}

/** The renamed names of the `utilities` of each package, as the report says them. */
const RENAMED_UTILITIES: [string, string][] = [
  [
    CORE_PACKAGE,
    'in 6.0 getCurrentVolumeViewportSlice is getCurrentSliceData and getVolumeViewportsContainingSameVolumes is getViewportsWithSameVolumes; the 5.x names are deprecated aliases',
  ],
  [
    TOOLS_PACKAGE,
    'in 6.0 getClosestImageIdForStackViewport is getClosestSourceImageId; the 5.x name is a deprecated alias',
  ],
];

/**
 * Reports each member of the `utilities` of the core or of the tools that a
 * file reads with a computed name (`utilities[name]`): the step cannot tell
 * whether it is a renamed name. A string in brackets is the table's.
 */
function reportComputedAccesses(run: Run): void {
  for (const node of run.rootNode.findAll({
    rule: { kind: 'subscript_expression' },
  })) {
    const index = node.field('index');

    if (!index || index.kind() === 'string' || index.kind() === 'number') {
      continue;
    }

    for (const [packageName, names] of RENAMED_UTILITIES) {
      if (pathOf(node.field('object'), packageName) === 'utilities') {
        report(
          run,
          'manual',
          `utilities[${index.text()}]: a computed name; ${names}`,
          node
        );
      }
    }
  }
}

/**
 * The rewrites of this family that no table entry says: the 5.x modules of
 * the two functions of the core, the renamed names in an import of a module
 * whose path stays, and the reports of a computed member of `utilities` and
 * of the 5.x key outside a configuration.
 */
export function rewrite(run: Run): void {
  rewriteModulePaths(run, MOVED_MODULES, {});
  rewriteRenamedNames(run);
  reportComputedAccesses(run);
  reportOldKey(run);
}
