import { declarationNodeOf, staticKeyName, unwrap } from '../lib.ts';
import type { Node } from '../lib.ts';
import { pathOf, report, typeModulePath } from '../rules.ts';
import { constValue } from './display-sets.ts';
import type { Run } from '../rules.ts';

const tools = '@cornerstonejs/tools';
const representation =
  'Use defaultRepresentation for the viewport default. Choose a representation on the item display for one segmentation. Omit a missing default rather than passing null';
const scopeCategories =
  'Use scope.annotation for measurements and scope.segmentation for all segmentation representations. Check which source and phase should match';
// A beta list replaced every exception. Never turn it into additions only.
const scopeMoved =
  'Move rules to view.scope.configure(rules). Change one exception with view.scope.exclude(target) or view.scope.reset(target). An exclude list here replaced every exception, so keep only the exceptions this call meant';

function toolsType(node: Node) {
  if (node?.kind() !== 'nested_type_identifier') return;
  const [module, name] = node.children().filter((n) => n.isNamed());
  if (typeModulePath(module, tools) === 'Types') return name.text();
}

function declaredType(holder: Node) {
  return holder
    ?.field('type')
    ?.children()
    .find((n) => n.isNamed());
}

/** A map value is known only when the local declaration specifies its type.
 * Follow both map.get(key) and for (const entry of map.values()).
 * An arbitrary object with a field called view is not evidence. */
function mapValueType(call: Node, operation: string) {
  const fn = call?.kind() === 'call_expression' && call.field('function');
  if (!fn || fn.field('property')?.text() !== operation) return;
  const source = fn.field('object');
  let owner: Node | undefined;
  if (source?.kind() === 'identifier')
    owner = declarationNodeOf(source)?.parent();
  else if (source?.field('object')?.kind() === 'this') {
    const body = source.ancestors().find((n) => n.kind() === 'class_body');
    owner = body
      ?.children()
      .find(
        (field) =>
          field.kind() === 'public_field_definition' &&
          field.field('name')?.text() === source.field('property')?.text()
      );
  }
  const map = declaredType(owner) ?? owner?.field('value');
  if (
    !map ||
    !['Map', 'ReadonlyMap'].includes(
      (map.field('constructor') ?? map.field('name'))?.text()
    )
  )
    return;
  return map
    .field('type_arguments')
    ?.children()
    .filter((n) => n.isNamed())[1];
}

function recordType(expr: Node) {
  if (!expr) return;
  const node = unwrap(expr);
  if (node.kind() === 'call_expression') return mapValueType(node, 'get');
  if (node.kind() !== 'identifier') return;
  const owner = declarationNodeOf(node)?.parent();
  if (owner?.kind() === 'for_in_statement')
    return mapValueType(owner.field('right'), 'values');
  return declaredType(owner) ?? mapValueType(owner?.field('value'), 'get');
}

export function typedSegmentationInput(value: Node): boolean {
  return toolsType(recordType(value)) === 'SegmentationPublicInput';
}

/** A beta scope used one category per representation. */
function renamedScope(input: Node | undefined) {
  return (
    input?.kind() === 'object' &&
    input
      .children()
      .some(
        (n) =>
          n.kind() === 'pair' &&
          ['measurement', 'contour', 'labelmap', 'surface'].includes(
            staticKeyName(n.field('key'))
          )
      )
  );
}

export function checkSettings(run: Run, value: Node, snapshot = false) {
  if (value?.kind() !== 'object') return;
  for (const pair of value.children()) {
    if (
      pair.kind() !== 'pair' &&
      pair.kind() !== 'shorthand_property_identifier'
    )
      continue;
    const key = pair.field('key') ?? pair;
    const name = pair.kind() === 'pair' ? staticKeyName(key) : key.text();
    const input = pair.field('value');
    let reason: string | undefined;
    if (name === 'representation') reason = representation;
    else if (!snapshot && (name === 'styles' || name === 'overrides'))
      reason =
        'Use item.display.forViewport(viewport) for local appearance or restore a complete DisplaySnapshot. configure only accepts pane options';
    else if (name === 'scope' && !snapshot)
      reason = scopeMoved + (renamedScope(input) ? '. ' + scopeCategories : '');
    else if (name === 'scope' && renamedScope(input)) reason = scopeCategories;
    else if (
      name === 'collections' &&
      input?.kind() === 'object' &&
      input
        .children()
        .some(
          (n) =>
            n.kind() === 'pair' &&
            /^['"]hidden['"]$/.test(n.field('value')?.text())
        )
    )
      reason =
        'List the collections to admit, using edit or view. Leave an excluded collection out and check wildcard access';
    else if (
      input?.kind() === 'null' &&
      [
        'collections',
        'activeSegmentationId',
        'defaultRepresentation',
        'drawTo',
        'scope',
        'editing',
        'renderInactiveSegmentations',
      ].includes(name)
    )
      reason =
        name === 'activeSegmentationId'
          ? 'Pass undefined to clear the brush target. Omitting the field keeps it in a patch'
          : 'Omit a field to keep it in a patch. For replacement use restore with the intended settings. Do not substitute null for an omitted field';
    if (reason && !run.edits.covers(key))
      report(run, 'manual', name + ': ' + reason, key);
  }
}

// A service helper returning a pane can also hide a breaking change from
// TypeScript. Only follow a local function with a single direct return.
function returnsPane(value: Node) {
  const call = value?.kind() === 'identifier' ? constValue(value) : value;
  if (call?.kind() !== 'call_expression') return false;
  const fn = call.field('function');
  if (fn?.kind() !== 'identifier') return false;
  const owner = declarationNodeOf(fn)?.parent();
  const definition =
    owner?.kind() === 'function_declaration' ? owner : constValue(fn);
  let body = definition?.field('body');
  if (body?.kind() === 'statement_block') {
    const statements = body
      .children()
      .filter((n) => n.isNamed() && n.kind() !== 'comment');
    if (statements.length !== 1 || statements[0].kind() !== 'return_statement')
      return false;
    body = statements[0].children().find((n) => n.isNamed());
  }
  return (
    body?.kind() === 'call_expression' &&
    pathOf(body.field('function'), tools) === 'display.forViewport'
  );
}

/** Check the beta fields that kept the type name, including calls on
 * typed controls stored by an application service. Do not guess a viewport. */
export function checkDisplayTypes(
  run: Run,
  calls: Node[],
  advice: Record<string, string>
) {
  if (
    !/DisplayStyle|DisplaySettings|DisplaySnapshot|ViewportDisplay|forViewport/.test(
      run.rootNode.text()
    )
  )
    return;
  const viewFields = new Set<string>();
  const containers = new Set<string>();
  for (const type of run.rootNode.findAll({
    rule: { kind: 'nested_type_identifier' },
  })) {
    const name = toolsType(type);
    const parent = type.parent();
    if (name === 'DisplayStyle' && parent?.kind() !== 'generic_type') {
      report(
        run,
        'manual',
        "DisplayStyle: supply the target type, for example Types.DisplayStyle<'Labelmap'>. Keep annotation and segmentation styles separate",
        type
      );
    }
    if (parent?.kind() !== 'type_annotation') continue;
    const owner = parent.parent();
    if (name === 'DisplaySettings' || name === 'DisplaySnapshot')
      checkSettings(run, owner?.field('value'), name === 'DisplaySnapshot');
    if (name !== 'ViewportDisplay' || owner?.kind() !== 'property_signature')
      continue;
    const record = owner
      .ancestors()
      .find((n) =>
        ['type_alias_declaration', 'interface_declaration'].includes(n.kind())
      )
      ?.field('name');
    if (record) {
      const field = owner.field('name').text();
      containers.add(record.text() + '.' + field);
      viewFields.add(field);
    }
  }
  for (const call of calls) {
    const fn = call.field('function');
    const key = fn?.field('property');
    if (
      !key ||
      run.edits.covers(key) ||
      run.handled.has(key.range().start.index)
    )
      continue;
    const name = key.text();
    if (
      !Object.prototype.hasOwnProperty.call(advice, name) &&
      name !== 'configure'
    )
      continue;
    const target = fn.field('object');
    const field = target?.field('property')?.text();
    if (field && viewFields.has(field)) {
      const container = recordType(target.field('object'));
      if (!container || !containers.has(container.text() + '.' + field))
        continue;
    } else if (
      toolsType(recordType(target)) !== 'ViewportDisplay' &&
      !returnsPane(target)
    )
      continue;
    if (name === 'configure')
      checkSettings(
        run,
        call
          .field('arguments')
          ?.children()
          .find((n) => n.isNamed())
      );
    else
      report(
        run,
        'manual',
        'ViewportDisplay.' + name + ': ' + advice[name],
        key
      );
  }
}
