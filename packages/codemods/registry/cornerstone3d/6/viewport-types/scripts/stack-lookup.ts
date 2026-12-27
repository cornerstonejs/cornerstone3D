import {
  bindsAt,
  isBoundTo,
  isCoreEnum,
  isOptionalCall,
  isRenderingEngine,
  methodCall,
  objectEntries,
  referencesOf,
  stableBinding,
} from './lib.ts';
import type { EditSet, Node } from './lib.ts';

function children(node: Node) {
  return node.children().filter((n) => n.isNamed() && n.kind() !== 'comment');
}

/** Only an inline array or a local const used exclusively by setViewports. */
function singleStackId(input: Node): Node | undefined {
  let list = input;
  if (input.kind() === 'identifier') {
    const name = stableBinding(input);
    if (!name || referencesOf(name).length !== 1) return;
    list = name.parent().field('value');
  }
  if (list?.kind() !== 'array' || list.children()[1]?.text() === ',') return;
  const entries = children(list);
  if (entries.length !== 1 || entries[0].kind() !== 'object') return;
  const { hasSpread, pairs, keys } = objectEntries(entries[0]);
  if (
    hasSpread ||
    keys.some((key) => key.startsWith('[')) ||
    new Set(keys).size !== keys.length
  )
    return;
  const type = pairs.get('type')?.field('value');
  if (
    type?.kind() !== 'member_expression' ||
    type.field('property')?.text() !== 'STACK' ||
    !isCoreEnum(type.field('object'), 'ViewportType')
  )
    return;

  return (
    pairs.get('viewportId')?.field('value') ??
    children(entries[0]).find(
      (child) =>
        child.kind() === 'shorthand_property_identifier' &&
        child.text() === 'viewportId'
    )
  );
}

/** Recover the ID while STACK and ORTHOGRAPHIC are still distinct.
 * The read must immediately follow setup, with no intervening engine changes.
 * A list saved in a local is allowed only for one immediate [0] read. */
export function rewriteStackLookup(root: Node, edits: EditSet) {
  for (const call of root.findAll({
    rule: { pattern: '$ENGINE.getStackViewports()' },
  })) {
    const access = methodCall(call);
    if (
      !access ||
      isOptionalCall(call) ||
      access.object.kind() !== 'identifier' ||
      !isRenderingEngine(access.object)
    )
      continue;
    const engine = stableBinding(access.object);
    if (!engine) continue;
    const declaration = call
      .ancestors()
      .find((node) => node.kind() === 'lexical_declaration');
    const body = declaration?.parent();
    if (!body || !['statement_block', 'program'].includes(body.kind()))
      continue;
    const statements = children(body);
    const index = statements.findIndex((s) => s.id() === declaration.id());
    const previous = statements[index - 1];
    if (previous?.kind() !== 'expression_statement') continue;
    const setup = children(previous)[0];
    const input = methodCall(setup);
    if (
      input?.method !== 'setViewports' ||
      input.args.length !== 1 ||
      isOptionalCall(setup) ||
      !isBoundTo(input.object, engine)
    )
      continue;
    const id = singleStackId(input.args[0]);
    if (
      !id ||
      !['string', 'identifier', 'shorthand_property_identifier'].includes(
        id.kind()
      )
    )
      continue;
    const binding = id.kind() === 'string' ? undefined : stableBinding(id);
    if (id.kind() !== 'string' && (!binding || !bindsAt(root, binding, call)))
      continue;

    const decl = children(declaration)[0];
    if (
      children(declaration).length !== 1 ||
      decl.kind() !== 'variable_declarator'
    )
      continue;
    let read = call;
    let target = decl;
    if (decl.field('value')?.id() === call.id()) {
      const name = decl.field('name');
      if (
        name.kind() !== 'identifier' ||
        declaration.children()[0].text() !== 'const'
      )
        continue;
      const uses = referencesOf(name);
      const next = statements[index + 1];
      if (
        uses.length !== 1 ||
        next?.kind() !== 'lexical_declaration' ||
        children(next).length !== 1 ||
        declaration.find({ rule: { kind: 'comment' } })
      )
        continue;
      read = uses[0];
      target = children(next)[0];
    }
    const lookup = read.parent();
    if (
      lookup?.kind() !== 'subscript_expression' ||
      lookup.field('object')?.id() !== read.id() ||
      lookup.field('index')?.text() !== '0' ||
      target.field('value')?.id() !== lookup.id() ||
      lookup.find({
        rule: { any: [{ kind: 'optional_chain' }, { kind: 'comment' }] },
      })
    )
      continue;

    const replace = lookup.replace(
      `${access.object.text()}.getViewport(${id.text()})`
    );
    if (read === call) edits.add(replace);
    else {
      const end = declaration.range().end.index;
      const gap = root.text().slice(end, target.parent().range().start.index);
      edits.add(
        {
          ...declaration.replace(''),
          endPos: end + (/^\s*$/.test(gap) ? gap.length : 0),
        },
        replace
      );
    }
  }
}
