import {
  bindsAt,
  declarationNodeOf,
  isShadowedAt,
  isStableBinding,
  keptValue,
  PackageImports,
  referencesOf,
  removeProperty,
  stableBinding,
  viewportEvidence,
} from '../lib.ts';
import type { Node } from '../lib.ts';
import { importReferences, noteRewritten, pathOf, report } from '../rules.ts';
import type { Run } from '../rules.ts';
import { constValue } from './display-sets.ts';
import {
  fields,
  item,
  simple,
  rendererNote,
  styleText,
} from './display-targets.ts';
import type { Use, Replacement } from './display-targets.ts';
import { lockNote } from './history.ts';
import { checkDisplayTypes, checkSettings } from './display-types.ts';

const tools = '@cornerstonejs/tools';
const methods = new Set([
  'setVisible',
  'setStyle',
  'getStyle',
  'getSegmentColor',
  'setRepresentation',
  'setHighlight',
]);
const viewControls = new Set(['list', 'set', 'update', 'snapshot']);
const settingsNote =
  'Use configure for pane options, view.scope for scope rules and exclusions, and restore for a snapshot. Review null resets, collection access, styles and overrides. Select the edit target explicitly';
const previewNote =
  'Use segmentation.getPreview(viewport) on the live viewport for the selected segmentation and phase. A missing preview returns undefined';
const toItem =
  'Choose an existing annotation, segmentation or segment. Use its display for shared changes or display.forViewport(viewport) for local changes. For bulk changes use batch. Initialize visibility on import for future records';
const groupDefaults =
  'ToolGroup style inheritance is retired. Choose tool or representation defaults, viewport defaults or an explicit item';
const collectionDefaults =
  'Use collections.get(id)?.display.setStyle(style) for inherited collection styles or its display.forViewport(viewport) for a local style. Set colors on individual items';
const contextNote =
  'Use context.forViewport(viewport) for controls. Keep item.display.forViewport(viewport) for appearance';

// Also used by the registry for destructured properties, method references
// and module mocks left behind by the call rewrites.
export const legacyDisplay: Record<string, string> = {
  forViewport: contextNote,
  unload:
    'The preview only unloaded collections. Calling unload with an annotation or segmentation now deletes its data everywhere. Review the target and use unload only for intentional cleanup',
  setReadOnly:
    'Import setReadOnly from @cornerstonejs/tools. An unknown collection is rejected. Keep editing disabled until the collection exists and you have verified its read-only state',
  setLocked: lockNote,
  collections:
    'Keep the application collection policy in the application. Read or configure collections on context.forViewport(viewport)',
  renderInactiveSegmentations:
    'Read or configure renderInactiveSegmentations on context.forViewport(viewport)',
  set: settingsNote,
  update: settingsNote,
  snapshot: 'Read a snapshot from context.forViewport(viewport).snapshot()',
  ...Object.fromEntries([...methods].map((method) => [method, toItem])),
};

function movableTarget(method: string, args: Node[]) {
  const [target, flag] = args;
  const policy = method === 'setReadOnly';
  if (
    !target ||
    args.length !== (policy ? 2 : 1) ||
    (policy && !['true', 'false', 'identifier'].includes(flag.kind()))
  )
    return false;
  const value = target.kind() === 'identifier' ? constValue(target) : target;
  const keys = fields(value, [
    'annotationUID',
    'segmentationId',
    'segmentIndex',
    'collectionId',
  ]);
  if (!keys || !simple(value)) return false;
  // The preview could protect a collection before import and could only
  // unload whole collections. Leave calls with changed effects for review.
  if (policy ? keys.collectionId : !keys.collectionId) return false;
  if (keys.segmentIndex && !(policy && keys.segmentationId)) return false;
  return (
    [keys.collectionId, keys.annotationUID, keys.segmentationId].filter(Boolean)
      .length === 1
  );
}

function argumentsOf(call: Node) {
  return (
    call
      .field('arguments')
      ?.children()
      .filter((child) => child.isNamed()) ?? []
  );
}
function risky(call: Node) {
  return (
    !!call.field('type_arguments') ||
    !!call.find({
      rule: {
        any: [
          { kind: 'comment' },
          { kind: 'optional_chain' },
          { kind: 'spread_element' },
        ],
      },
    })
  );
}

/** A previously captured viewport must still be in scope and refer to the
 * same binding. Do not repeat a getter or a function call at a later time. */
function localView(run: Run, source: Node) {
  const direct = source.kind() === 'call_expression';
  const call = direct
    ? source
    : source.kind() === 'identifier' && constValue(source);
  if (!call || call.kind() !== 'call_expression') return;
  const path = pathOf(call.field('function'), tools);
  if (path !== 'display.forViewport' && path !== 'context.forViewport') return;
  const [viewport, ...rest] = argumentsOf(call);
  if (rest.length || viewport?.kind() !== 'identifier' || risky(call))
    return { call };
  const binding = stableBinding(viewport);
  if (
    !direct &&
    !(binding
      ? bindsAt(run.rootNode, binding, source)
      : !declarationNodeOf(viewport) &&
        !isShadowedAt(run.rootNode, viewport.text(), source))
  )
    return { call };
  return { call, viewport: viewport.text() };
}

function objectOperation(
  use: Use,
  viewport: string | undefined,
  key: string,
  args: Node[]
): Replacement | undefined {
  const [target, value, kind] = args;
  if (!target || args.length > 3 || !simple(target)) return;
  const keys = fields(target, [
    'annotationUID',
    'segmentationId',
    'segmentIndex',
  ]);
  if (!keys) return;
  const { annotationUID, segmentationId, segmentIndex } = keys;
  if (
    !!annotationUID === !!segmentationId ||
    (annotationUID && (segmentIndex || kind))
  )
    return;
  const id = annotationUID ?? segmentationId;
  const none = value?.kind() === 'null';
  const repr = kind?.text();
  if (kind && !simple(kind)) return;
  let action: string;
  let review: string | undefined;
  if (
    key === 'getStyle' &&
    args.length <= 2 &&
    (!value || (!annotationUID && simple(value)))
  ) {
    action = 'getStyle(' + (value?.text() ?? '') + ')';
  } else if (key === 'getSegmentColor' && segmentIndex && args.length === 1) {
    action = 'getColor()';
  } else if (
    key === 'setVisible' &&
    args.length === 2 &&
    ['true', 'false', 'null'].includes(value.kind())
  ) {
    action = none ? 'resetVisibility()' : 'setVisible(' + value.text() + ')';
  } else if (
    key === 'setRepresentation' &&
    segmentationId &&
    !segmentIndex &&
    args.length === 2 &&
    simple(value)
  ) {
    action = none
      ? 'resetRepresentation()'
      : 'setRepresentation(' + value.text() + ')';
  } else if (
    key === 'setHighlight' &&
    viewport &&
    args.length === 2 &&
    simple(value)
  ) {
    action = 'setHighlight(' + value.text() + ')';
  } else if (key === 'setStyle' && value && simple(value)) {
    const patch = styleText(value);
    if (!patch) return;
    if (patch !== value.text()) review = rendererNote;
    const suffix = repr ? ', ' + repr : '';
    action = none
      ? 'resetStyle(' + (repr ? 'undefined' + suffix : '') + ')'
      : 'setStyle(' + patch + suffix + ')';
  } else return;
  const text =
    item(use, id, segmentIndex, viewport, !!annotationUID) + '.' + action;
  return { text, review };
}

function defaultOperation(
  use: Use,
  view: (() => string) | undefined,
  key: string,
  args: Node[]
): Replacement | undefined {
  const [target, value] = args;
  if (!target) return;
  const write = key === 'setStyle';
  if (
    write
      ? args.length !== 2 || value.kind() === 'null'
      : key !== 'getStyle' || args.length !== 1
  )
    return;
  const tool = fields(target, ['toolName'])?.toolName;
  const mask =
    target.kind() === 'string' &&
    /^['"](Contour|Labelmap|Surface)['"]$/.test(target.text());
  if (!mask && !tool) return;
  const patch = write && styleText(value);
  if (write && !patch) return;
  const receiver = view?.() ?? use(mask ? 'segmentation' : 'annotation');
  const selector = view || mask ? target.text() : tool.text();
  return {
    text:
      receiver +
      (write ? '.setDefaultStyle(' : '.getDefaultStyle(') +
      selector +
      (write ? ', ' + patch : '') +
      ')',
    review: write && patch !== value.text() ? rendererNote : undefined,
  };
}

// The earlier beta used set for replacement and update for patches.
// Restrict the move to options that have the same meaning in a pane.
function paneOptions(settings: Node) {
  const values = fields(settings, [
    'collections',
    'activeSegmentationId',
    'drawTo',
    'editing',
    'renderInactiveSegmentations',
    'defaultRepresentation',
  ]);
  if (!values) return false;
  return Object.entries(values).every(([key, value]) => {
    if (key === 'collections') {
      const map = fields(value);
      return (
        !!map &&
        Object.values(map).every((mode) =>
          /^['"](edit|view)['"]$/.test(mode.text())
        )
      );
    }
    return value.kind() !== 'null' && simple(value);
  });
}

// Follow a direct result or a stable local binding. A service return or
// reassignment requires a reader who knows where the object goes next.
function usesOfResult(call: Node) {
  const value = keptValue(call);
  const holder = value.parent();
  const name =
    holder?.kind() === 'variable_declarator' &&
    holder.field('value')?.id() === value.id() &&
    holder.field('name');
  return name && name.kind() === 'identifier' && isStableBinding(name)
    ? referencesOf(name)
    : [value];
}

function memberOf(ref: Node) {
  const object = keptValue(ref);
  const access = object.parent();
  return access?.field('object')?.id() === object.id() ? access : undefined;
}

function editsSnapshot(call: Node) {
  return usesOfResult(call).some((ref) => {
    let access = memberOf(ref);
    if (!access) return false;
    while (memberOf(access)) access = memberOf(access);
    const parent = access.parent();
    return (
      parent?.field('left')?.id() === access.id() &&
      ['assignment_expression', 'augmented_assignment_expression'].includes(
        parent.kind()
      )
    );
  });
}

function paneSnapshot(run: Run, settings: Node) {
  const call =
    settings.kind() === 'identifier' ? constValue(settings) : settings;
  if (call?.kind() !== 'call_expression') return false;
  const fn = call.field('function');
  const view = fn?.field('object');
  return (
    fn?.field('property')?.text() === 'snapshot' &&
    !editsSnapshot(call) &&
    !!view &&
    !!localView(run, view)
  );
}

type Apply = () => boolean;

function rewriteControl(
  run: Run,
  call: Node,
  method: string,
  shared: boolean,
  schedule: (apply: Apply) => void
) {
  const property = call.field('function')?.field('property');
  if (!property) return;
  const [arg, ...rest] = argumentsOf(call);
  if (method === 'list') {
    if (
      !rest.length &&
      arg?.kind() === 'string' &&
      /^['"]measurement['"]$/.test(arg.text())
    ) {
      schedule(() => {
        if (
          !run.edits.add(
            arg.replace(arg.text().replace('measurement', 'annotation'))
          )
        )
          return false;
        noteRewritten(run, 'list', arg);
        return true;
      });
    }
    return;
  }
  if (shared) {
    report(
      run,
      'manual',
      'display.' + method + ': ' + contextNote + '. ' + settingsNote,
      property
    );
    return;
  }
  if (method === 'snapshot') {
    if (
      !rest.length &&
      /^['"]overrides['"]$/.test(arg?.text() ?? '') &&
      !risky(call)
    ) {
      schedule(() => {
        if (!run.edits.add(call.field('arguments').replace('()'))) return false;
        noteRewritten(run, 'snapshot', arg);
        return true;
      });
    }
    return;
  }
  const snapshot = method === 'set' && !!arg && paneSnapshot(run, arg);
  if (!arg || rest.length || risky(call) || (!snapshot && !paneOptions(arg))) {
    report(run, 'manual', method + ': ' + settingsNote, property);
    return;
  }
  schedule(() => {
    if (
      !run.edits.add(
        property.replace(method === 'set' ? 'restore' : 'configure')
      )
    )
      return false;
    noteRewritten(run, method, property);
    if (snapshot)
      report(
        run,
        'review',
        'restore: verify any overrides changed after snapshot and preserve the snapshot identities',
        property
      );
    return true;
  });
}

// A preview belongs to a mask. Resolve the pane's current session at the
// point of use, preserving the old boolean when no preview is pending.
function rewritePreview(
  run: Run,
  imports: PackageImports,
  consumed: Set<number>
) {
  for (const preview of run.rootNode.findAll({
    rule: {
      kind: 'member_expression',
      has: { field: 'property', regex: '^preview$' },
    },
  })) {
    const source = preview.field('object');
    const local = source && localView(run, source);
    if (!local || run.edits.covers(preview)) continue;
    const access = preview.parent();
    const method = access?.field('property')?.text();
    const site = method === 'pending' ? access : access?.parent();
    if (!source || !access || !site) continue;
    const valid =
      access.field('object')?.id() === preview.id() &&
      ((method === 'pending' &&
        ![
          'assignment_expression',
          'augmented_assignment_expression',
          'update_expression',
        ].includes(site.parent()?.kind())) ||
        ((method === 'accept' || method === 'reject') &&
          site?.field('function')?.id() === access.id() &&
          !argumentsOf(site).length));
    const evidence =
      local.viewport && viewportEvidence(argumentsOf(local.call)[0]);
    if (!valid || !evidence || risky(site)) {
      report(run, 'manual', 'preview: ' + previewNote, preview);
      continue;
    }
    const getter =
      imports.ensure('segmentation', { at: preview }) +
      '.getPreview(' +
      local.viewport +
      ')';
    const suffix =
      method === 'pending' ? ' !== undefined' : '?.' + method + '() ?? false';
    if (run.edits.add(site.replace('(' + getter + suffix + ')'))) {
      if (source.kind() === 'call_expression')
        consumed.add(source.range().start.index);
      noteRewritten(run, 'preview.' + method, preview);
      if (evidence !== 'core')
        report(run, 'review', 'preview: ' + previewNote, preview);
    }
  }
}

function rewriteViewRead(run: Run, method: string, result: Node) {
  for (const use of usesOfResult(result)) {
    const read = memberOf(use);
    const field = read?.field('property');
    if (!field || run.edits.covers(field)) continue;
    if (method === 'snapshot' && field.text() === 'representation') {
      if (run.edits.add(field.replace('defaultRepresentation')))
        noteRewritten(run, 'snapshot.representation', field);
      continue;
    }
    if (method !== 'inspect' || field.text() !== 'mode') continue;
    const comparison = read.parent();
    if (
      comparison?.kind() !== 'binary_expression' ||
      !/^(===|!==|==|!=)$/.test(comparison.field('operator')?.text() ?? '') ||
      read.children().some((node) => node.kind() === 'optional_chain')
    )
      continue;
    const other =
      comparison.field('left')?.id() === read.id()
        ? comparison.field('right')
        : comparison.field('left');
    if (
      other?.kind() === 'string' &&
      /^['"]hidden['"]$/.test(other.text()) &&
      !isShadowedAt(run.rootNode, 'undefined', other) &&
      run.edits.add(other.replace('undefined'))
    )
      noteRewritten(run, 'inspect.mode', other);
  }
}

type PendingEdits = Map<number, { property: Node; apply: Apply }>;

// A wrapper returning the old view can hide appearance calls in another
// file. Change the receiver and its controls only if all uses can migrate.
function planView(run: Run, call: Node, pending: PendingEdits) {
  const changes: Array<() => void> = [];
  for (const ref of usesOfResult(call)) {
    if (run.edits.covers(ref)) continue;
    const access = memberOf(ref);
    const property = access?.field('property');
    if (!property) {
      report(
        run,
        'manual',
        'display.forViewport: ' +
          contextNote +
          '. Check callers of this saved or returned view',
        call
      );
      return;
    }
    const method = property.text();
    const result = access.parent();
    if (
      (method === 'snapshot' || method === 'inspect') &&
      result?.field('function')?.id() === access.id()
    ) {
      if (method === 'snapshot' && editsSnapshot(result)) {
        report(
          run,
          'manual',
          'snapshot: Review writes to the saved settings before migrating both snapshot and restore. Preserve item identities',
          property
        );
        return;
      }
      changes.push(() => rewriteViewRead(run, method, result));
    }
    if (run.edits.covers(property)) continue;
    const edit = pending.get(property.id());
    if (edit) {
      changes.push(() => {
        if (edit.apply()) pending.delete(property.id());
      });
      continue;
    }
    if (methods.has(method) || ['set', 'update', 'preview'].includes(method)) {
      // Unsafe calls already carry their own manual diagnostic.
      if (
        method !== 'preview' &&
        access.parent()?.field('function')?.id() !== access.id()
      )
        report(run, 'manual', method + ': ' + contextNote, property);
      return;
    }
  }
  return changes;
}

/** Consume the tools export, never an item's .display or an unrelated view.
 * Work from the outside in so a whole expression wins over an inner call. */
export function rewritePresentation(
  run: Run,
  calls: Node[],
  imports: PackageImports
) {
  const consumed = new Set<number>();
  const views: Node[] = [];
  const pending: PendingEdits = new Map();
  rewritePreview(run, imports, consumed);
  for (const call of calls) {
    const fn = call.field('function');
    if (!fn || run.edits.covers(fn.field('property') ?? fn)) continue;
    const method = fn.field('property')?.text();
    const source = fn.field('object');
    const use: Use = (name) => imports.ensure(name, { at: call });
    if (
      (method === 'setReadOnly' || method === 'unload') &&
      pathOf(source, tools) === 'display'
    ) {
      if (
        !risky(call) &&
        movableTarget(method, argumentsOf(call)) &&
        run.edits.add(fn.replace(imports.ensure(method, { at: call })))
      ) {
        consumed.add(source.range().start.index);
        noteRewritten(run, 'display.' + method, fn);
      }
      continue;
    }
    if (
      method === 'forViewport' &&
      pathOf(fn, tools) === 'display.forViewport'
    ) {
      if (
        fn.find({
          rule: { any: [{ kind: 'optional_chain' }, { kind: 'comment' }] },
        })
      ) {
        report(run, 'manual', contextNote, fn);
        continue;
      }
      views.push(call);
      continue;
    }
    if (
      source &&
      (method === 'configure' || method === 'restore') &&
      localView(run, source)
    ) {
      checkSettings(run, argumentsOf(call)[0], method === 'restore');
      continue;
    }
    if (!source || !(methods.has(method) || viewControls.has(method))) continue;
    const shared = pathOf(source, tools) === 'display';
    const local = !shared && localView(run, source);
    if (!shared && !local) continue;
    // Renaming a control or a default style requires a migrated receiver.
    // Item operations replace the entire call and can stand on their own.
    const schedule = (apply: Apply) => {
      const property = fn.field('property');
      if (
        !local ||
        source.kind() !== 'identifier' ||
        pathOf(local.call.field('function'), tools) !== 'display.forViewport'
      ) {
        if (!apply())
          report(
            run,
            'manual',
            method +
              ': Another edit overlaps this call. ' +
              (viewControls.has(method) ? settingsNote : toItem),
            property
          );
        return;
      }
      pending.set(property.id(), { property, apply });
    };
    if (viewControls.has(method)) {
      rewriteControl(run, call, method, shared, schedule);
      continue;
    }
    const args = argumentsOf(call);
    const viewport = local && local.viewport;
    const view = local
      ? () =>
          source.kind() === 'identifier'
            ? source.text()
            : use('context') + '.forViewport(' + viewport + ')'
      : undefined;
    const safe = !risky(call) && (shared || viewport);
    const itemEdit = safe
      ? objectOperation(use, viewport || undefined, method, args)
      : undefined;
    const result =
      itemEdit ??
      (safe ? defaultOperation(use, view, method, args) : undefined);
    if (!result) {
      const target = args[0]?.text() ?? '';
      const hint = /toolGroupId/.test(target)
        ? groupDefaults
        : /collectionId/.test(target) && method.includes('Style')
          ? collectionDefaults
          : toItem;
      report(run, 'manual', method + ': ' + hint, fn);
      continue;
    }
    const needsResult =
      method.startsWith('set') &&
      result.text.includes('?.display') &&
      call.parent()?.kind() !== 'expression_statement';
    const text = needsResult ? '(' + result.text + ' ?? false)' : result.text;
    const apply = () => {
      // A style can itself read another style or a saved setting. When
      // only the method changes, leave the argument edits independent.
      const renamed =
        method === 'setStyle' ? 'setDefaultStyle' : 'getDefaultStyle';
      const justMethod = !itemEdit && !shared && source.kind() === 'identifier';
      const edits = justMethod
        ? [fn.field('property').replace(renamed)]
        : [call.replace(text)];
      if (justMethod && result.review === rendererNote) {
        const flag = fields(args[1])?.useSliceRendering;
        if (!flag) return false;
        edits.push(removeProperty(flag.parent()));
      }
      if (!run.edits.add(...edits)) return false;
      consumed.add(source.range().start.index);
      noteRewritten(run, method, call);
      if (result.review)
        report(run, 'review', method + ': ' + result.review, call);
      return true;
    };
    if (itemEdit) {
      if (!apply())
        report(
          run,
          'manual',
          method + ': Another edit overlaps this call. ' + toItem,
          fn
        );
    } else schedule(apply);
  }
  for (const call of views) {
    const fn = call.field('function');
    if (!fn || run.edits.covers(fn)) continue;
    const edits = planView(run, call, pending);
    if (!edits) continue;
    const context = imports.ensure('context', { at: call });
    if (run.edits.add(fn.replace(context + '.forViewport'))) {
      consumed.add(fn.field('object').range().start.index);
      noteRewritten(run, 'display.forViewport', fn);
      edits.forEach((apply) => apply());
    }
  }
  // One unsafe use can keep a captured view on the old API. Report every
  // dependent call, including those after the use that stopped planning.
  for (const { property } of pending.values()) {
    report(
      run,
      'manual',
      property.text() +
        ': Migrate this call together with the saved view. ' +
        contextNote,
      property
    );
  }
  checkDisplayTypes(run, calls, {
    set: settingsNote,
    update: settingsNote,
    ...Object.fromEntries([...methods].map((key) => [key, toItem])),
  });
  // Rules run after the family rewrites. A changed argument alone is not
  // enough to suppress the diagnostic at the original method.
  for (const access of run.rootNode.findAll({
    rule: { kind: 'member_expression' },
  })) {
    const key = access.field('property');
    if (
      key &&
      Object.prototype.hasOwnProperty.call(legacyDisplay, key.text()) &&
      (run.edits.covers(key) || run.handled.has(access.range().start.index)) &&
      pathOf(access.field('object'), tools) === 'display'
    ) {
      run.handled.add(key.range().start.index);
    }
  }
  // Keep the import when policy, scope or an unconverted call still needs it.
  for (const spec of run.rootNode.findAll({
    rule: { kind: 'import_specifier' },
  })) {
    if (
      spec.field('name')?.text() !== 'display' ||
      !spec
        .ancestors()
        .some(
          (node) =>
            node.kind() === 'import_statement' &&
            node.field('source')?.text().slice(1, -1) === tools
        )
    )
      continue;
    const local = spec.field('alias')?.text() ?? 'display';
    const refs = importReferences(run, spec, local);
    if (
      refs.length &&
      refs.every((node) => consumed.has(node.range().start.index))
    )
      imports.remove('display', local);
  }
}
