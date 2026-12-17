import type { Node } from '../lib.ts';
import {
  bracketKey,
  declarationNodeOf,
  isStableBinding,
  isWrite,
  referencesOf,
  unwrap,
} from '../lib.ts';
import { importOf, pathOf, report } from '../rules.ts';
import type { Run } from '../rules.ts';
import { constValue } from './display-sets.ts';

const toolPackages = ['@cornerstonejs/tools', '@cornerstonejs/ai'];
const preview = 'use segmentation.getPreview(viewport) to check for a draft';
const cancel =
  'use context.forViewport(viewport).cancel() to cancel one interaction';
const guidance = new Map([
  [
    'previewData',
    'use segmentation.getPreview(viewport) to check, accept or reject a draft. Use segmentation.editSegmentMask for custom previews',
  ],
  ['hasPreviewData', preview],
  [
    'acceptPreview',
    'resolve segmentation.getPreview(viewport) and call preview.accept(). Undo restores the editable preview',
  ],
  [
    'rejectPreview',
    'use segmentation.getPreview(viewport)?.reject(). Undo reopens a published preview. Get a fresh handle after Undo',
  ],
  ['shouldResolvePreviewRequests', preview],
  ['cancelActiveOperation', cancel],
  ['cancelInProgress', cancel],
  [
    'createAnnotationMemo',
    'use annotation.state.updateAnnotationData or removeAnnotation with recordHistory. Custom tool gestures must finish the edit before recording history',
  ],
  [
    'createAnnotationState',
    'use annotation.state.updateAnnotationData with recordHistory to capture a data change',
  ],
]);

function isToolClass(node?: Node) {
  return (
    !!node &&
    toolPackages.some((pkg) =>
      /^[A-Za-z0-9_]+Tool$/.test(pathOf(node, pkg) ?? '')
    )
  );
}

/** Only diagnose calls whose receiver can be tied to an imported tool.
 * Escape handlers in applications also use the name cancelActiveOperation. */
function toolInstance(node: Node, depth = 0): boolean {
  if (depth > 4) return false;
  const receiver = unwrap(node);
  if (receiver.kind() === 'new_expression')
    return isToolClass(receiver.field('constructor'));
  if (receiver.kind() === 'identifier') {
    const binding = declarationNodeOf(receiver);
    if (!binding || !isStableBinding(binding)) return false;
    const type = binding
      .parent()
      ?.field('type')
      ?.children()
      .find((item) => item.isNamed());
    if (type?.kind() === 'type_identifier') {
      const from = importOf(type);
      return (
        !!from &&
        toolPackages.includes(from.source) &&
        from.name?.endsWith('Tool')
      );
    }
    const value = constValue(receiver);
    return !!value && toolInstance(value, depth + 1);
  }
  if (
    receiver.kind() !== 'call_expression' ||
    receiver.field('function')?.field('property')?.text() !== 'getToolInstance'
  )
    return false;
  const id = receiver
    .field('arguments')
    ?.children()
    .find((item) => item.isNamed());
  return (
    id?.field('property')?.text() === 'toolName' &&
    isToolClass(id.field('object'))
  );
}

// This is a review hint only. Keep the const-only rule for transformations.
// Follow a let through direct assignments in the same block. A conditional
// write or a write inside a callback makes the receiver ambiguous.
function letValue(use: Node): Node | undefined {
  const name = declarationNodeOf(use);
  const holder = name?.parent();
  const statement = holder?.parent();
  if (
    holder?.kind() !== 'variable_declarator' ||
    holder.field('name')?.id() !== name.id() ||
    statement?.children()[0]?.text() !== 'let'
  )
    return;
  let value = holder.field('value') ?? undefined;
  const offset = use.range().start.index;
  const block = statement.parent();
  for (const ref of referencesOf(name).filter(isWrite)) {
    const assign = ref.parent();
    const line = assign?.parent();
    if (
      assign?.kind() !== 'assignment_expression' ||
      line?.kind() !== 'expression_statement' ||
      line.parent()?.id() !== block?.id()
    )
      return;
    if (
      assign.range().end.index <= offset &&
      (!value || value.range().start.index < assign.range().start.index)
    ) {
      value = assign.field('right') ?? undefined;
    }
  }
  return value && value.range().end.index <= offset ? value : undefined;
}

function isPreview(node: Node, depth = 0) {
  const source = unwrap(node);
  if (source.kind() === 'identifier' && depth < 4) {
    const init = constValue(source) ?? letValue(source);
    return !!init && isPreview(init, depth + 1);
  }
  return (
    source.kind() === 'call_expression' &&
    pathOf(source.field('function'), '@cornerstonejs/tools') ===
      'segmentation.getPreview'
  );
}

export function reportDrawingChange(run: Run, value: Node) {
  const method = value.field('property')?.text() ?? bracketKey(value);
  const message = guidance.get(method);
  const receiver = value.field('object');
  if (receiver && method === 'reject' && isPreview(receiver)) {
    report(
      run,
      'review',
      'preview.reject: Undo reopens the corrected preview. Redo rejects it again. Get a fresh handle after Undo',
      value
    );
    return;
  }
  if (!message || !receiver) return;
  const matches =
    method === 'previewData' || method.startsWith('createAnnotation')
      ? isToolClass(receiver)
      : toolInstance(receiver);
  if (matches) report(run, 'manual', method + ': ' + message, value);
}
