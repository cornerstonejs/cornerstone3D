import {
  bindsAt,
  declarationNodeOf,
  isShadowedAt,
  PackageImports,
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
  'Use configure for pane options and restore for a snapshot. Review null resets, collection access, scope, styles and overrides. Select the edit target explicitly';
const previewNote =
  'Use segmentation.getPreview(viewport) on the live viewport for the selected segmentation and phase. A missing preview returns undefined';
const toItem =
  'Choose an existing annotation, segmentation or segment. Use its display for shared changes or display.forViewport(viewport) for local changes. For bulk changes use batch. Initialize visibility on import for future records';
const defaults =
  'ToolGroup and collection style inheritance is retired. Choose tool or representation defaults, viewport defaults or an explicit item';
const contextNote =
  'Use context.forViewport(viewport) for controls. Keep item.display.forViewport(viewport) for appearance';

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

function paneSnapshot(run: Run, settings: Node) {
  const call =
    settings.kind() === 'identifier' ? constValue(settings) : settings;
  if (call?.kind() !== 'call_expression') return false;
  const fn = call.field('function');
  const view = fn?.field('object');
  return (
    fn?.field('property')?.text() === 'snapshot' &&
    !!view &&
    !!localView(run, view)
  );
}

function rewriteControl(run: Run, call: Node, method: string, shared: boolean) {
  const property = call.field('function')?.field('property');
  if (!property) return;
  const [arg, ...rest] = argumentsOf(call);
  if (method === 'list') {
    if (
      !rest.length &&
      arg?.kind() === 'string' &&
      /^['"]measurement['"]$/.test(arg.text()) &&
      run.edits.add(
        arg.replace(arg.text().replace('measurement', 'annotation'))
      )
    ) {
      noteRewritten(run, 'list', arg);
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
      !risky(call) &&
      run.edits.add(call.field('arguments').replace('()'))
    ) {
      noteRewritten(run, 'snapshot', arg);
    }
    return;
  }
  const snapshot = method === 'set' && !!arg && paneSnapshot(run, arg);
  if (!arg || rest.length || risky(call) || (!snapshot && !paneOptions(arg))) {
    report(run, 'manual', method + ': ' + settingsNote, property);
    return;
  }
  if (
    run.edits.add(property.replace(method === 'set' ? 'restore' : 'configure'))
  ) {
    noteRewritten(run, method, property);
    if (snapshot)
      report(
        run,
        'review',
        'restore: verify any overrides changed after snapshot and preserve the snapshot identities',
        property
      );
  }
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

/** Consume the tools export, never an item's .display or an unrelated view.
 * Work from the outside in so a whole expression wins over an inner call. */
export function rewritePresentation(
  run: Run,
  calls: Node[],
  imports: PackageImports
) {
  const consumed = new Set<number>();
  rewritePreview(run, imports, consumed);
  for (const call of calls) {
    if (run.edits.covers(call)) continue;
    const fn = call.field('function');
    if (!fn) continue;
    const method = fn.field('property')?.text();
    const source = fn.field('object');
    const use: Use = (name) => imports.ensure(name, { at: call });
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
      if (run.edits.add(fn.replace(use('context') + '.forViewport'))) {
        consumed.add(source.range().start.index);
        noteRewritten(run, 'display.forViewport', fn);
      }
      continue;
    }
    if (!source || !(methods.has(method) || viewControls.has(method))) continue;
    const shared = pathOf(source, tools) === 'display';
    const local = !shared && localView(run, source);
    if (!shared && !local) continue;
    if (viewControls.has(method)) {
      rewriteControl(run, call, method, shared);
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
    let result: Replacement | undefined;
    if (!risky(call) && (shared || viewport)) {
      result = objectOperation(use, viewport || undefined, method, args);
      result ??= defaultOperation(use, view, method, args);
    }
    if (!result) {
      const hint = /toolGroupId|collectionId/.test(args[0]?.text() ?? '')
        ? defaults
        : toItem;
      report(run, 'manual', method + ': ' + hint, fn);
      continue;
    }
    const needsResult =
      method.startsWith('set') &&
      result.text.includes('?.display') &&
      call.parent()?.kind() !== 'expression_statement';
    const text = needsResult ? '(' + result.text + ' ?? false)' : result.text;
    if (run.edits.add(call.replace(text))) {
      consumed.add(source.range().start.index);
      noteRewritten(run, method, call);
      if (result.review)
        report(run, 'review', method + ': ' + result.review, call);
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
