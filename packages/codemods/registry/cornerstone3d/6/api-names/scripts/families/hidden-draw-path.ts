import { isOptionalCall, methodCall } from '../lib.ts';
import type { Node } from '../lib.ts';
import type { Edit } from 'codemod:ast-grep';
import { noteRewritten, receiverEvidence } from '../rules.ts';
import type { ExportRule, Rules, Run } from '../rules.ts';
import { importsCornerstone } from './display-sets.ts';

/**
 * How a pane draws is hidden in 6.0 (ticket #98, lane HV1): an application
 * says what a planar viewport shows and where, and the library decides
 * whether it draws the images or their volume; the picture is the same.
 * `viewport.ensureVolume()` and `viewport.getCurrentMode()` are internal
 * members, and so are the three utilities that read the mode and the type
 * of the mode. The public report of how a pane draws is
 * `viewport.getRenderPlan()`.
 */

/** The text of a call of `ensureVolume()` that the step does not delete. */
const ENSURE_VOLUME =
  'ensureVolume() is internal in 6.0: the library moves a pane to the volume of its images by itself where only a volume draws what is asked (another plane, a slab, Crosshairs; a layer or a segmentation of another series is cut out of its own volume), so delete the call; its answer is always what the pane can draw';

/** The text of a read of the mode of a viewport. */
const CURRENT_MODE =
  'getCurrentMode() is internal in 6.0: the library decides whether a pane draws the images or their volume, and the picture is the same; delete a test that chose a path by it, read viewport.getRenderPlan() where the application shows how a pane draws, viewport.type for the family of a viewport and viewport.getDisplaySets() for what it shows';

/** The utilities that read the mode of a viewport. */
const MODE_UTILITIES = [
  'getViewportContentMode',
  'viewportIsInStackMode',
  'viewportIsInVolumeMode',
];

/**
 * The condition of an `if` that the display-sets step of 5.x wrote around
 * an `ensureVolume()`: a test that the viewport is planar.
 */
const PLANAR_TEST =
  /^\(\s*[\w$.?]+\.type\s*===\s*[\w$.]*ViewportType\.PLANAR\s*\)$/;

export const rules: Rules = {
  exports: [
    ...MODE_UTILITIES.map(
      (name): ExportRule => ({
        namespace: 'utilities',
        name,
        manual: `utilities.${name} is internal in 6.0, as viewport.getCurrentMode() is: the library decides whether a pane draws the images or their volume; read viewport.getRenderPlan() where the application shows how a pane draws, and viewport.type for the family of a viewport`,
      })
    ),
    {
      namespace: 'Types',
      name: 'ViewportContentMode',
      manual:
        'Types.ViewportContentMode is internal in 6.0, as viewport.getCurrentMode() is: type what the application shows with Types.RenderPlanLayer or its own values',
    },
  ],
  members: [
    { receiver: 'viewport', name: 'ensureVolume', manual: ENSURE_VOLUME },
    { receiver: 'viewport', name: 'getCurrentMode', manual: CURRENT_MODE },
  ],
  keys: [],
};

/**
 * The rewrites of this family that no table entry says: each statement that
 * only calls `ensureVolume()` of a Cornerstone viewport (`await
 * viewport.ensureVolume()`, also with a display set id, with `void` or
 * without `await`) is deleted, as the earlier runs of the display-sets and
 * api-names steps wrote it after a mount. An `if` that holds nothing else
 * and tests that the viewport is planar, as the display-sets step wrote it,
 * goes with it. A call whose answer the code reads, an optional call, a
 * call with more arguments and a call that is all that its block holds
 * (the block would be left empty) stay, and the table reports them.
 */
export function rewrite(run: Run): void {
  if (!importsCornerstone(run)) {
    return;
  }

  for (const call of run.rootNode.findAll({
    rule: { kind: 'call_expression' },
  })) {
    const parts = methodCall(call);

    if (
      parts?.method !== 'ensureVolume' ||
      parts.args.length > 1 ||
      isOptionalCall(call) ||
      !receiverEvidence(parts.object, 'viewport')
    ) {
      continue;
    }

    const statement = callStatement(call);
    const removed = statement ? removedNode(statement) : undefined;

    if (!removed) {
      continue;
    }

    if (run.edits.add(removeLines(run.rootNode, removed))) {
      noteRewritten(run, 'ensureVolume: the call -> deleted', parts.property);
    }
  }
}

/**
 * The expression statement that does nothing but the call: the call itself,
 * or the call after `await` or `void`.
 */
function callStatement(call: Node): Node | undefined {
  let node = call;
  let parent = node.parent();

  if (
    parent?.kind() === 'await_expression' ||
    (parent?.kind() === 'unary_expression' && /^void\b/.test(parent.text()))
  ) {
    node = parent;
    parent = node.parent();
  }

  return parent?.kind() === 'expression_statement' ? parent : undefined;
}

/**
 * The node to delete for a statement: the `if` around it when the `if` has
 * no `else`, holds nothing else and tests that the viewport is planar; the
 * statement when its block holds more; nothing when the statement is all
 * that a block holds, which would be left empty.
 */
function removedNode(statement: Node): Node | undefined {
  const block = statement.parent();

  if (block?.kind() !== 'statement_block') {
    return statement;
  }

  const others = block
    .children()
    .filter(
      (child) =>
        child.isNamed() &&
        child.kind() !== 'comment' &&
        child.id() !== statement.id()
    );

  if (others.length) {
    return statement;
  }

  const ifStatement = block.parent();

  return ifStatement?.kind() === 'if_statement' &&
    !ifStatement.field('alternative') &&
    PLANAR_TEST.test(ifStatement.field('condition')?.text() ?? '')
    ? ifStatement
    : undefined;
}

/**
 * Returns an edit that deletes a node with its line, when nothing else is
 * on its lines, and the empty line before it when only the end of its block
 * or another empty line follows; otherwise the node alone. The ranges of
 * the nodes count UTF-8 bytes and the text counts UTF-16 units, so the
 * lines are found in the text and the edit is given in bytes.
 */
function removeLines(rootNode: Node, node: Node): Edit {
  const source = rootNode.text();
  const { start, end } = node.range();
  const first = indexOfByte(source, start.index);
  const last = indexOfByte(source, end.index);
  const lineStart = source.lastIndexOf('\n', first - 1) + 1;
  const lineEnd = source.indexOf('\n', last);
  const after = lineEnd === -1 ? source.length : lineEnd + 1;

  if (
    source.slice(lineStart, first).trim() ||
    source.slice(last, after).trim()
  ) {
    const spaceBefore = /[ \t]*$/.exec(source.slice(lineStart, first));

    return {
      startPos: start.index - (spaceBefore?.[0].length ?? 0),
      endPos: end.index,
      insertedText: '',
    };
  }

  const before = source.slice(0, lineStart);
  const emptyLineBefore = /\n[ \t]*\n$/.test(before);
  const closesOrEmpty = /^[ \t]*(\}|\n|$)/.test(source.slice(after));
  const removedFrom =
    emptyLineBefore && closesOrEmpty
      ? before.lastIndexOf('\n', before.length - 2) + 1
      : lineStart;

  return {
    startPos: byteOfIndex(source, removedFrom),
    endPos: byteOfIndex(source, after),
    insertedText: '',
  };
}

/** The number of UTF-8 bytes of the UTF-16 unit at an index of a text. */
function bytesAt(text: string, index: number): number {
  const code = text.charCodeAt(index);

  if (code < 0x80) {
    return 1;
  }

  if (code < 0x800) {
    return 2;
  }

  return code >= 0xd800 && code < 0xe000 ? 2 : 3;
}

/** The index in a text of a UTF-8 byte offset. */
function indexOfByte(text: string, byteOffset: number): number {
  let bytes = 0;
  let index = 0;

  while (index < text.length && bytes < byteOffset) {
    bytes += bytesAt(text, index);
    index += 1;
  }

  return index;
}

/** The UTF-8 byte offset of an index in a text. */
function byteOfIndex(text: string, index: number): number {
  let bytes = 0;

  for (let at = 0; at < index; at += 1) {
    bytes += bytesAt(text, at);
  }

  return bytes;
}
