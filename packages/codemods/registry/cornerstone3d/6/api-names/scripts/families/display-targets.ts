import type { Node } from '../lib.ts';
import { constValue } from './display-sets.ts';
import {
  staticKeyName,
  viewportEvidence,
  unwrap,
  declarationNodeOf,
} from '../lib.ts';

type Replacement = { text: string; review?: string };
export type Rewrite = (
  path: string,
  args: Node[],
  display: string
) => Replacement | undefined;

export function field(key: string, node: Node) {
  return node.text() === key ? key : key + ': ' + node.text();
}

/** Read an exact literal. Never discard a computed property, a spread,
 * a getter, a duplicate or an unknown key. */
export function fields(object: Node, allowed?: string[]) {
  if (object?.kind() !== 'object') return;
  const values: Record<string, Node> = Object.create(null);
  for (const node of object.children().filter((child) => child.isNamed())) {
    const pair = node.kind() === 'pair';
    if (!pair && node.kind() !== 'shorthand_property_identifier') return;
    const key = pair ? staticKeyName(node.field('key')) : node.text();
    if (!key || key in values || (allowed && !allowed.includes(key))) return;
    values[key] = pair ? node.field('value') : node;
  }
  return values;
}

/** A string ID cannot identify the owner. A reference proven to be a
 * Cornerstone viewport lets us drop the .id without reading it twice. */
export function viewOf(display: string, id: Node) {
  const viewport = viewportText(id);
  return viewport && display + '.forViewport(' + viewport + ')';
}

export function viewportText(id: Node) {
  if (!id) return;
  if (id.kind() === 'identifier' && constValue(id)) {
    const alias = unwrap(constValue(id));
    const original = alias.field('object');
    if (original?.kind() !== 'identifier') return;
    const binding = declarationNodeOf(original);
    // Do not reach around a shadowing function parameter.
    if (!binding || !sameScope(id, alias)) return;
    id = alias;
  }
  const object = id?.field('object');
  if (
    !object ||
    id.field('property')?.text() !== 'id' ||
    viewportEvidence(object) !== 'core'
  )
    return;
  return object.text();
}

function sameScope(use: Node, declaration: Node) {
  const block = (node: Node) =>
    node
      .ancestors()
      .find(
        (parent) =>
          parent.kind() === 'program' ||
          parent.kind() === 'statement_block' ||
          parent.kind() === 'arrow_function'
      );
  return block(use)?.id() === block(declaration)?.id();
}
