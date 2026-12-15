import { deleteNote } from './history.ts';
import type { Edit } from 'codemod:ast-grep';
import {
  bracketKey,
  importSource,
  isNameTaken,
  isShadowedAt,
  staticKeyName,
} from '../lib.ts';
import type { Node } from '../lib.ts';
import { importReferences, noteRewritten, pathOf, report } from '../rules.ts';
import type { Run, Rules } from '../rules.ts';
import { rewriteAnnotation, annotationChanges } from './annotations.ts';
import {
  rewriteSegmentation,
  segmentationChanges,
  liftConfig,
  checkSegmentOptions,
} from './segmentations.ts';
import { rewriteSignature } from './display-signatures.ts';
import { reportDrawingChange } from './drawing.ts';
import { constValue } from './display-sets.ts';
import {
  contourCall,
  rtCall,
  rtAnnotations,
  contourChanges,
} from './contours.ts';

import {
  movePreview,
  interpolationPackage,
  checkGrowCut,
} from './mask-operations.ts';

const tools = '@cornerstonejs/tools';
const adapters = '@cornerstonejs/adapters';
const polySeg = '@cornerstonejs/polymorphic-segmentation';

const uncheckedDeletes = new Set([
  'segmentation.removeSegment',
  'segmentation.state.removeSegmentation',
  'segmentation.removeSegmentation',
  'segmentation.helpers.clearSegmentValue',
  'annotation.state.removeAnnotation',
  'annotation.state.removeAnnotations',
  'annotation.state.restore',
]);

function ignoresResult(call: Node) {
  let parent = call.parent();
  while (
    parent &&
    ['parenthesized_expression', 'await_expression'].includes(parent.kind())
  ) {
    parent = parent.parent();
  }
  return (
    parent?.kind() === 'expression_statement' ||
    (parent?.kind() === 'unary_expression' && parent.text().startsWith('void'))
  );
}

/** The mapping of calls that require a decision, including shapes that we
 * cannot rewrite. A removed name on an unrelated object is none of these. */
const changes: Record<string, string> = {
  ...annotationChanges,
  ...segmentationChanges,
  ...contourChanges,
};
// Use the registry's binding, destructuring and mock rules for references
// that a direct call rewrite did not consume.
const namespaces = new Set([
  'annotation.visibility',
  'annotation.locking',
  'annotation.config.style',
  'segmentation.activeSegmentation',
  'segmentation.segmentationStyle',
  'segmentation.config',
  'segmentation.config.color',
  'segmentation.config.style',
  'segmentation.config.visibility',
  'segmentation.segmentLocking',
]);
export const rules: Rules = {
  exports: Object.entries({
    ...changes,
    ...Object.fromEntries(
      [...namespaces].map((path) => [
        path,
        /[Ll]ocking$/.test(path)
          ? 'use annotation.get(uid) or segmentation.get(id)?.segment(index) for user locks and setReadOnly for policy'
          : 'use display or display.forViewport(viewport). Resolve the member first',
      ])
    ),
  }).flatMap(([path, manual]) => {
    const dot = path.lastIndexOf('.');
    const namespace = path.slice(0, dot);
    const rule = {
      package: tools,
      namespace,
      name: path.slice(dot + 1),
      manual,
      label: path,
    };
    const root = namespace.split('.')[0];
    return [
      rule,
      {
        ...rule,
        package: tools + '/' + root.toLowerCase(),
        namespace: namespace.slice(root.length + 1),
      },
    ];
  }),
};
rules.exports.push({
  package: adapters,
  namespace: 'adaptersRT.Cornerstone3D.RTSS',
  name: 'generateContourSetsFromLabelmap',
  label: rtCall,
  manual: contourChanges[contourCall],
});
rules.exports.push({
  package: adapters,
  namespace: 'adaptersRT.Cornerstone3D.RTSS',
  name: 'generateRTSSFromAnnotations',
  label: rtAnnotations,
  manual:
    'pass the annotations first and use { segmentation, ...options } for stored contours. Omit segmentation for threshold ROIs',
});
for (const name of [
  'computeContourData',
  'createAndAddContourSegmentationsFromClippedSurfaces',
]) {
  rules.exports.push({
    package: polySeg,
    name,
    manual:
      'For display use view.setRepresentation. For geometry use computeContourCuts(sourceId, { viewport }). To store a copy use createContourAnnotations(cuts, { viewport, segmentationId }) then annotation.state.addAnnotations. A raw map does not contain annotationUIDsMap.',
  });
}
// These names still resolve. The change is only visible at runtime.
rules.exports.push({
  package: tools,
  namespace: 'Enums.Events',
  name: 'ANNOTATION_ADDED',
  value: 'CORNERSTONE_TOOLS_ANNOTATION_ADDED',
  review:
    'a single annotation fires once. Origin IDs are optional. Subscribe to ANNOTATIONS_ADDED for bulk import and restore',
});
for (const [path, review] of Object.entries({
  'annotation.state.addChildAnnotation':
    'only use parent links for ordinary annotations. For cutouts migrate the family with importLegacyAnnotations and use annotation.get(uid)?.contour?.addHole(points)',
  'annotation.state.clearParentAnnotation':
    'check the boolean result. To fill a cutout use annotation.get(uid)?.contour?.fillHole(holeId)',
  'utilities.contourSegmentation.createPolylineHole':
    'the source outline is consumed by the target. Keep the owner UID and use contour.holes for the cutouts',
})) {
  const [root, member, name] = path.split('.');
  rules.exports.push(
    {
      package: tools,
      namespace: root + '.' + member,
      name,
      label: path,
      review,
    },
    {
      package: tools + '/' + root,
      namespace: member,
      name,
      label: path,
      review,
    }
  );
}

const presentation =
  'subscribe to display.forViewport(viewport) and read the current rows. Use DISPLAY_MODIFIED for settings changes';
for (const name of [
  'SEGMENTATION_REPRESENTATION_ADDED',
  'SEGMENTATION_REPRESENTATION_MODIFIED',
  'SEGMENTATION_REPRESENTATION_REMOVED',
]) {
  rules.exports.push({
    package: tools,
    namespace: 'Enums.Events',
    name,
    value: 'CORNERSTONE_TOOLS_' + name,
    manual: presentation,
  });
}
for (const name of [
  'SegmentationRepresentationModifiedEventType',
  'SegmentationRepresentationModifiedEventDetail',
  'SegmentationRepresentationRemovedEventType',
  'SegmentationRepresentationRemovedEventDetail',
]) {
  rules.exports.push({
    package: tools,
    namespace: 'Types.EventTypes',
    name,
    manual: presentation,
  });
}
const names = new Set(rules.exports.map((rule) => rule.name));

/** The same tools import can supply the new name. Avoid a shadowing local
 * and never introduce a value import in a file with only type imports. */
function displayImport(
  run: Run,
  at: Node
): { value: string; edit?: Edit } | undefined {
  const { rootNode } = run;
  const imports = rootNode
    .children()
    .filter(
      (node) =>
        node.kind() === 'import_statement' &&
        importSource(node) === tools &&
        !/^import\s+type\b/.test(node.text())
    );
  let named: Node | undefined;
  for (const statement of imports) {
    const namespace = statement.find({ rule: { kind: 'namespace_import' } });
    const namespaceName = namespace
      ?.find({ rule: { kind: 'identifier' } })
      ?.text();
    if (namespaceName && !isShadowedAt(rootNode, namespaceName, at)) {
      return { value: namespaceName + '.display' };
    }
    const specifiers = statement.findAll({
      rule: { kind: 'import_specifier' },
    });
    for (const specifier of specifiers) {
      if (/^type\s/.test(specifier.text())) continue;
      named ??= specifier;
      if (specifier.field('name')?.text() === 'display') {
        const local = specifier.field('alias')?.text() ?? 'display';
        if (!isShadowedAt(rootNode, local, at)) return { value: local };
      }
    }
  }
  if (!named) return;
  let value = 'display';
  if (isNameTaken(rootNode, value)) {
    value = 'cornerstoneDisplay';
    let suffix = 2;
    while (isNameTaken(rootNode, value))
      value = 'cornerstoneDisplay' + suffix++;
  }
  const startPos = named.range().start.index;
  const insertedText =
    (value === 'display' ? value : 'display as ' + value) + ', ';
  return { value, edit: { startPos, endPos: startPos, insertedText } };
}

function member(node: Node) {
  return node?.field('property')?.text() ?? (node && bracketKey(node));
}

const statePaths = new Set([
  'getAnnotations',
  'getNumberOfAnnotations',
  'getAnnotation',
  'addSegment',
  'updateSegment',
  'removeAnnotation',
  'removeSegment',
  'removeSegmentation',
  'clearSegmentValue',
  'restore',
  'removeAnnotations',
  'addAnnotation',
]);
const publicSubpaths = new Set([
  tools + '/segmentation/helpers/getSegmentationActor',
  tools + '/segmentation/labelmapModel/labelmapPrimaryLayerFields',
]);

/** A deep import can expose a writer that bypasses store validation. */
function stateImports(run: Run) {
  for (const value of run.rootNode.findAll({ rule: { kind: 'string' } })) {
    const source = value.text().slice(1, -1);
    if (
      publicSubpaths.has(source) ||
      (!source.startsWith(tools + '/segmentation/') &&
        !source.startsWith(tools + '/annotation/'))
    )
      continue;
    const parent = value.parent();
    if (
      parent.field('source')?.id() !== value.id() &&
      !(
        parent.kind() === 'arguments' &&
        ['require', 'import'].includes(
          parent.parent()?.field('function')?.text()
        )
      )
    )
      continue;
    report(
      run,
      'manual',
      source +
        ': use the annotation, segmentation or display exports of @cornerstonejs/tools',
      value
    );
  }
}

/** A literal submodule import of a retired namespace can go when
 * every reference is the receiver of a call that we actually changed.
 * Keep mixed imports for review, including re-exports and type uses. */
function removeUnusedReceivers(run: Run, consumed: Set<number>) {
  if (!consumed.size) return;
  for (const statement of run.rootNode.children()) {
    if (
      statement.kind() !== 'import_statement' ||
      statement.find({ rule: { kind: 'comment' } })
    )
      continue;
    const source = importSource(statement);
    if (source !== tools + '/annotation' && source !== tools + '/segmentation')
      continue;
    const specs = statement.findAll({ rule: { kind: 'import_specifier' } });
    if (specs.length !== 1 || !/^import\s*\{/.test(statement.text())) continue;
    const spec = specs[0];
    const name = spec.field('name').text();
    if (!namespaces.has(source.slice(tools.length + 1) + '.' + name)) continue;
    const references = importReferences(
      run,
      spec,
      spec.field('alias')?.text() ?? name
    );
    if (
      !references.length ||
      !references.every((reference) =>
        consumed.has(reference.range().start.index)
      )
    )
      continue;
    if (run.edits.add(statement.replace('')))
      noteRewritten(run, 'unused ' + name + ' import', statement);
  }
}

/** A caller may save through the result of getAnnotationManager. Other
 * application managers can use the same verbs without using Cornerstone. */
function reportStateReferences(run: Run, value: Node) {
  const name = member(value);
  const parent = value.field('object');
  if (
    [
      'enabledElement',
      'childAnnotationUIDs',
      'parentAnnotationUID',
      'polyline',
    ].includes(name)
  ) {
    const owner =
      (name === 'enabledElement' && member(parent) === 'metadata') ||
      (name === 'polyline' && member(parent) === 'contour')
        ? parent.field('object')
        : parent;
    const record =
      name === 'polyline' && member(owner) === 'data'
        ? owner.field('object')
        : owner;
    const get = record?.kind() === 'identifier' ? constValue(record) : record;
    if (
      get?.kind() === 'call_expression' &&
      toolsPath(get.field('function')) === 'annotation.state.getAnnotation'
    ) {
      if (name === 'enabledElement') {
        report(
          run,
          'manual',
          'annotation.metadata.enabledElement: keep the viewport where the action started. A compatible viewport may belong to a different pane',
          value
        );
      } else if (name === 'polyline') {
        report(
          run,
          'review',
          'annotation.data.contour.polyline is only the outer boundary. Include contour.holes when processing the region',
          value
        );
      } else {
        report(
          run,
          'review',
          name +
            ': contour holes now belong to data.contour.holes on the owner. Keep unrelated annotation links separate',
          value
        );
      }
    }
  }
  if (name === 'saveAnnotations' || name === 'restoreAnnotations') {
    const receiver =
      parent.kind() === 'identifier' ? constValue(parent) : parent;
    if (
      receiver?.kind() === 'call_expression' &&
      toolsPath(receiver.field('function')) ===
        'annotation.state.getAnnotationManager'
    ) {
      report(
        run,
        'manual',
        name +
          ': use annotation.state.save(query) and annotation.state.restore(snapshot). Convert saved data to a list of measurements with a selector',
        value
      );
    }
  }
  if (name === 'annotationManagerUID' && member(parent) === 'detail') {
    report(
      run,
      'review',
      'annotationManagerUID: for ANNOTATION_REMOVED read detail.annotation.collectionId',
      value
    );
  }
}

function toolsPath(fn: Node) {
  const path = pathOf(fn, tools);
  if (path) return path;
  for (const root of ['annotation', 'segmentation', 'utilities']) {
    const value = pathOf(fn, tools + '/' + root);
    if (value) return root + '.' + value;
  }
}

export function rewrite(run: Run) {
  const source = run.rootNode.text();
  const interpolation = source.includes(interpolationPackage);
  if (
    !interpolation &&
    !source.includes(tools) &&
    !source.includes(adapters) &&
    !source.includes(polySeg) &&
    !source.includes('@cornerstonejs/ai')
  )
    return;
  stateImports(run);
  if (
    source.includes(tools) &&
    /lastControlPointDeletionKeys|bindings/.test(source)
  ) {
    for (const property of run.rootNode.findAll({ rule: { kind: 'pair' } })) {
      const key = staticKeyName(property.field('key'));
      if (key !== 'key' && key !== 'lastControlPointDeletionKeys') continue;
      const parents = property
        .ancestors()
        .filter((ancestor) => ancestor.kind() === 'pair')
        .map((ancestor) => staticKeyName(ancestor.field('key')));
      if (
        key === 'lastControlPointDeletionKeys' ||
        (parents.includes('actions') && parents.includes('bindings'))
      ) {
        report(
          run,
          'manual',
          key +
            ': move keyboard shortcuts to the application or hotkeys.bind(viewer, bindings). Use annotation.removeLastPoint(viewport) for point deletion. Keep mouse and touch actions on the tool',
          property
        );
      }
    }
  }
  // A namespace followed by a specific property belongs to its leaf rule.
  // Report computed uses, partial destructuring and stored namespaces themselves.
  for (const value of run.rootNode.findAll({
    rule: {
      any: [{ kind: 'member_expression' }, { kind: 'subscript_expression' }],
    },
  })) {
    reportStateReferences(run, value);
    reportDrawingChange(run, value);
    const parent = value.parent();
    if (
      !parent ||
      parent.field('object')?.id() !== value.id() ||
      !member(parent)
    )
      continue;
    const key = value.field('property') ?? value.field('index');
    if (!key || !names.has(member(value))) continue;
    const path = toolsPath(value);
    if (path && namespaces.has(path)) run.handled.add(key.range().start.index);
  }
  const calls = run.rootNode.findAll({ rule: { kind: 'call_expression' } });
  const consumed = new Set<number>();
  let binding: ReturnType<typeof displayImport>;
  let insert: ReturnType<typeof displayImport>;
  for (const call of calls.reverse()) {
    const fn = call.field('function');
    if (!fn) continue;
    const name = member(fn);
    if (fn.text() === 'require' || fn.kind() === 'import') {
      const sourceNode = call
        .field('arguments')
        ?.children()
        .find((arg) => arg.kind() === 'string');
      const from = sourceNode?.text().slice(1, -1);
      if (
        from &&
        [
          tools,
          tools + '/annotation',
          tools + '/segmentation',
          polySeg,
          adapters,
        ].includes(from)
      ) {
        report(
          run,
          'manual',
          from +
            ': check CommonJS or dynamic bindings manually. Use static imports to migrate aliases, including locks, selectors, segment flags and deletes',
          call
        );
      }
    }
    const isInterpolation =
      interpolation && pathOf(fn, interpolationPackage) === 'interpolate';
    if (
      !isInterpolation &&
      (!name ||
        (!names.has(name) &&
          name !== 'addSegmentations' &&
          name !== 'hydrate' &&
          name !== 'run' &&
          !statePaths.has(name)))
    )
      continue;
    const rt =
      (name === 'generateContourSetsFromLabelmap' ||
        name === 'generateRTSSFromAnnotations') &&
      pathOf(fn, adapters);
    const path = isInterpolation
      ? 'interpolate'
      : rt === rtCall || rt === rtAnnotations
        ? rt
        : toolsPath(fn);
    if (!path) continue;
    const argsNode = call.field('arguments');
    const args = argsNode?.children().filter((child) => child.isNamed()) ?? [];
    const unsafe =
      !argsNode ||
      args.some((a) => a.kind() === 'spread_element') ||
      call.find({ rule: { kind: 'comment' } }) ||
      call.find({ rule: { kind: 'optional_chain' } }) ||
      call.field('type_arguments') ||
      run.edits.covers(call);
    if (isInterpolation) {
      movePreview(run, call, args[0], unsafe);
      continue;
    }
    if (path === 'utilities.segmentation.growCut.run') {
      checkGrowCut(run, call, args);
      continue;
    }
    if (
      path === 'segmentation.addSegment' ||
      path === 'segmentation.updateSegment'
    ) {
      checkSegmentOptions(run, path, args[1]);
      continue;
    }
    if (uncheckedDeletes.has(path) && ignoresResult(call)) {
      report(run, 'manual', path + ': ' + deleteNote, call);
      if (path === 'segmentation.state.removeSegmentation') {
        const key = fn.field('property') ?? fn.field('index');
        if (key) run.handled.add(key.range().start.index);
        continue;
      }
    }
    const moved = rewriteSignature(run, path, call, fn, args, unsafe);
    if (
      path === 'segmentation.addSegmentations' ||
      path === 'segmentation.state.addSegmentations'
    ) {
      liftConfig(run, args[0]);
      continue;
    }
    if (moved || unsafe || !Object.prototype.hasOwnProperty.call(changes, path))
      continue;
    binding = displayImport(run, call);
    const value = binding?.value;
    const result =
      value &&
      (rewriteAnnotation(path, args, value) ??
        rewriteSegmentation(path, args, value));
    if (!result || !run.edits.add(call.replace(result.text))) continue;
    const key = fn.field('property') ?? fn.field('index');
    if (key) run.handled.add(key.range().start.index);
    consumed.add(fn.range().start.index);
    if (binding?.edit) insert = binding;
    noteRewritten(run, path, call);
    if (result.review) report(run, 'review', path + ': ' + result.review, call);
  }
  removeUnusedReceivers(run, consumed);
  if (insert?.edit && !run.edits.add(insert.edit)) {
    throw new Error('cannot insert the display import');
  }
}
