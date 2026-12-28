import type { Edit } from 'codemod:ast-grep';
import type { Node } from '../lib.ts';
import { pathOf } from '../rules.ts';
import { constValue } from './display-sets.ts';
import {
  staticKeyName,
  isPlainValue,
  removeProperty,
  viewportEvidence,
  unwrap,
  declarationNodeOf,
} from '../lib.ts';

export type Use = (name: 'annotation' | 'segmentation' | 'context') => string;
/** `text` replaces the call, or `edit` changes the code around it. */
export type Replacement = { text: string; review?: string; edit?: Edit };
export type Rewrite = (
  path: string,
  args: Node[],
  use: Use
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
export function controls(use: Use, viewport?: string) {
  return viewport
    ? use('context') + '.forViewport(' + viewport + ')'
    : undefined;
}

/** Do not move getters, function calls or conditional side effects behind a lookup. */
export function simple(node: Node) {
  if (node?.kind() === 'member_expression') {
    return /^Enums\.SegmentationRepresentations\.(Labelmap|Contour|Surface)$/.test(
      pathOf(node, '@cornerstonejs/tools') ?? ''
    );
  }
  if (node?.kind() === 'object') {
    const values = fields(node);
    return !!values && Object.values(values).every(simple);
  }
  return (
    !!node &&
    (node.kind() === 'shorthand_property_identifier' || isPlainValue(node))
  );
}

export function item(
  use: Use,
  id: Node,
  index?: Node,
  viewport?: string,
  annotation = false
) {
  const source = use(annotation ? 'annotation' : 'segmentation');
  const instance =
    source +
    '.get(' +
    id.text() +
    ')' +
    (index ? '?.segment(' + index.text() + ')' : '');
  return (
    instance + '?.display' + (viewport ? '.forViewport(' + viewport + ')' : '')
  );
}

export const rendererNote =
  'useSliceRendering: mask rendering is automatic. Keep smoothEdges and remove only the renderer flag';

/** Replace an exact literal. A spread or an effectful value requires review. */
export function styleText(style: Node): string | undefined {
  if (style.kind() !== 'object' || !style.text().includes('useSliceRendering'))
    return style.text();
  const options = fields(style);
  const value = options?.useSliceRendering;
  if (!options || !value || !['true', 'false'].includes(value.kind())) return;
  const edit = removeProperty(value.parent());
  const offset = style.range().start.index;
  return (
    style.text().slice(0, Math.max(0, edit.startPos - offset)) +
    style.text().slice(edit.endPos - offset)
  );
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

/** The class whose `this` a node sees, with the expression it extends. */
export function classAround(
  node: Node
): { body: Node; base: Node } | undefined {
  for (const parent of node.ancestors()) {
    // A function has its own `this`. An arrow function has not.
    if (/^(generator_)?function(_|$)/.test(parent.kind())) return;
    if (parent.kind() !== 'class_body') continue;
    const base = parent
      .parent()
      ?.children()
      .find((child) => child.kind() === 'class_heritage')
      ?.find({
        rule: { any: [{ kind: 'identifier' }, { kind: 'member_expression' }] },
      });
    return base ? { body: parent, base } : undefined;
  }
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
