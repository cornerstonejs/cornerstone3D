import { deleteNote } from './history.ts';
import { legacyDisplay, rewritePresentation } from './presentation.ts';
import { rendererNote, styleText } from './display-targets.ts';
import {
  bracketKey,
  importSource,
  isStableBinding,
  PackageImports,
  referencesOf,
  removeProperty,
  unwrap,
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
  checkSurfaceConversion,
} from './segmentations.ts';
import { rewriteSignature } from './display-signatures.ts';
import { reportDrawingChange, reportInheritedMembers } from './drawing.ts';
import { constValue } from './display-sets.ts';
import {
  contourCall,
  rtCall,
  rtAnnotations,
  contourChanges,
} from './contours.ts';

import {
  checkHistoryOption,
  checkLabelLookup,
  checkOverwriteMode,
  checkOwnMemos,
  checkRowLoop,
  checkStrategies,
  editChanges,
  editNames,
  editorImport,
} from './segment-edits.ts';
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
  ...editChanges,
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
          : 'use live item.display for appearance and context.forViewport(viewport) for controls. Resolve the member first',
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
for (const [name, manual] of Object.entries(legacyDisplay)) {
  rules.exports.push({
    package: tools,
    namespace: 'display',
    name,
    label: 'display.' + name,
    manual,
  });
}
rules.exports.push({
  package: tools,
  namespace: 'Types',
  name: 'ScrollOptions',
  manual:
    'Use Types.ScrollOptions from @cornerstonejs/core for scrolling. Pass the viewport separately',
});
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
      'For display use mask.display.forViewport(viewport).setRepresentation. For geometry use computeContourCuts(sourceId, { viewport }). To store a copy use createContourAnnotations(cuts, { viewport, segmentationId }) then annotation.state.addAnnotations. A raw map does not contain annotationUIDsMap.',
  });
}
rules.exports.push({
  package: tools,
  name: 'CONSTANTS',
  manual:
    'Use display.defaultSegmentColor(index) for a default color. For the original array import COLOR_LUT from @cornerstonejs/tools/constants as a named export',
});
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
  'subscribe to context.forViewport(viewport) and read the current rows. Use DISPLAY_MODIFIED for settings changes';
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
    const editor = editorImport(source);
    if (
      publicSubpaths.has(source) ||
      (!editor &&
        !source.startsWith(tools + '/segmentation/') &&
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
        ': ' +
        (editor ??
          'use the annotation, segmentation or display exports of @cornerstonejs/tools'),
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
function sourceOf(node?: Node): Node | undefined {
  if (!node) return;
  const part = unwrap(node);
  return part.kind() === 'identifier' ? constValue(part) : part;
}

/** Only stored Cornerstone records have these read-only accessors. */
function checkAssignment(run: Run, value: Node, name: string, owner: Node) {
  if (!['isLocked', 'isVisible', 'locked'].includes(name)) return;
  const assignment = value.parent();
  // The left side of a comparison or a nullish fallback is still a read.
  if (
    !['assignment_expression', 'augmented_assignment_expression'].includes(
      assignment?.kind()
    ) ||
    assignment.field('left')?.id() !== value.id()
  )
    return;
  let record = sourceOf(owner);
  if (name === 'locked') {
    const list = sourceOf(record?.field('object'));
    if (!list || member(list) !== 'segments') return;
    record = sourceOf(list.field('object'));
  }
  if (
    record?.kind() !== 'call_expression' ||
    toolsPath(record.field('function')) !==
      (name === 'locked'
        ? 'segmentation.state.getSegmentation'
        : 'annotation.state.getAnnotation')
  )
    return;
  const advice =
    name === 'isVisible'
      ? 'Choose item.display.setVisible(value) or item.display.forViewport(viewport).setVisible(value). Pass visible on import for new items'
      : 'Use lock() or unlock() on the live ' +
        (name === 'locked' ? 'segment' : 'annotation') +
        ', or setReadOnly for application policy';
  report(
    run,
    'manual',
    name +
      ': stored fields are read-only and assignment throws in strict mode. ' +
      advice,
    value
  );
}

function reportStateReferences(run: Run, value: Node) {
  const name = member(value);
  const parent = value.field('object');
  checkAssignment(run, value, name, parent);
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

/** The path of an edit: one of Tools, or the interpolation of its add-on. */
function pathOfEdit(fn: Node | null) {
  return pathOf(fn, interpolationPackage) === 'interpolate'
    ? 'interpolate'
    : fn
      ? toolsPath(fn)
      : undefined;
}

const getDefaults = 'annotation.config.style.getDefaultToolStyles';
const setDefaults = 'annotation.config.style.setDefaultToolStyles';

/** The writes of the 5.x tool styles that this step moves, with their reads. */
const styleReads: Record<string, string> = {
  [setDefaults]: getDefaults,
  'annotation.config.style.setViewportToolStyles':
    'annotation.config.style.getViewportToolStyles',
};

/** `...styles.global` copies the shared style. Another use can keep or change it. */
function copiesGlobal(styles: Node) {
  const read = styles.parent();
  return (
    read?.kind() === 'member_expression' &&
    read.field('object')?.id() === styles.id() &&
    read.field('property')?.text() === 'global' &&
    read.parent()?.kind() === 'spread_element'
  );
}

/** The edit of a read of the old defaults that only copies the shared style:
 * in place, or through a constant that every use copies it from. */
function defaultsRead(call: Node, target: string) {
  const text = target + '.getDefaultStyle()';
  if (copiesGlobal(call)) {
    // The rewrite of a write takes the text of its argument as it is.
    const inWrite = call
      .ancestors()
      .some(
        (outer) =>
          outer.kind() === 'call_expression' &&
          toolsPath(outer.field('function')) === setDefaults
      );
    return inWrite ? undefined : call.parent().replace(text);
  }
  const holder = call.parent();
  const name = holder?.field('name');
  if (
    holder?.kind() !== 'variable_declarator' ||
    name?.kind() !== 'identifier' ||
    holder.field('type') ||
    !isStableBinding(name) ||
    holder.parent()?.parent()?.kind() === 'export_statement'
  )
    return;
  const uses = referencesOf(name);
  return uses.length && uses.every(copiesGlobal)
    ? call.replace('{ global: ' + text + ' }')
    : undefined;
}

/**
 * Moves the reads of the old default styles of a file, or none of them, and
 * returns the paths of the reads that stay. A new setter whose argument still
 * calls a removed getter throws at start-up, so its call has to stay too.
 */
function moveStyleReads(
  run: Run,
  calls: Node[],
  consumed: Set<number>,
  use: (at: Node) => string | undefined
) {
  const reads = calls.filter((call) =>
    Object.values(styleReads).includes(toolsPath(call.field('function')) ?? '')
  );
  const edits = reads.map((call) => {
    const target =
      toolsPath(call.field('function')) === getDefaults && use(call);
    return target ? defaultsRead(call, target) : undefined;
  });
  if (!edits.every(Boolean) || !run.edits.add(...edits))
    return new Set(reads.map((call) => toolsPath(call.field('function'))));
  for (const call of reads) {
    const fn = call.field('function');
    const key = fn.field('property') ?? fn.field('index');
    if (key) run.handled.add(key.range().start.index);
    consumed.add(fn.range().start.index);
    noteRewritten(run, getDefaults, call);
  }
  return new Set<string>();
}

/** Tells whether an argument holds a name or a call, and so maybe an old style. */
function holdsValue(argument: Node) {
  return !!argument.find({
    rule: {
      any: [
        { kind: 'identifier' },
        { kind: 'shorthand_property_identifier' },
        { kind: 'call_expression' },
        { kind: 'this' },
      ],
    },
  });
}

/** Never install a second handler or replace application shortcuts. */
function checkKeyboard(run: Run, calls: Node[]) {
  if (!/keydown|keyup|Escape/.test(run.rootNode.text())) return;
  const bound = calls.some(
    (call) => toolsPath(call.field('function')) === 'hotkeys.bind'
  );
  for (const call of calls) {
    const fn = call.field('function');
    const path = toolsPath(fn);
    if (
      path !== 'cancelActiveManipulations' &&
      path !== 'utilities.cancelActiveManipulations'
    )
      continue;
    report(
      run,
      'review',
      'Keyboard cancellation: ' +
        (bound
          ? 'hotkeys.bind already owns shortcuts in this file. Check for duplicate Escape handlers'
          : 'Keep application shortcuts and call context.forViewport(viewport).cancel() on Escape, or bind hotkeys once on the viewer and dispose on teardown'),
      call
    );
  }
}

function checkMaskRendering(run: Run, calls: Node[]) {
  if (!run.rootNode.text().includes('useSliceRendering')) return;
  for (const call of calls) {
    if (run.edits.covers(call) || !call.text().includes('useSliceRendering'))
      continue;
    const fn = call.field('function');
    const path = toolsPath(fn);
    if (
      !/^(segmentation\.(config\.style\.setStyle|setDefaultStyle|add\w*Representation\w*)|display\.setStyle)$/.test(
        path ?? ''
      )
    )
      continue;
    for (const property of call.findAll({ rule: { kind: 'pair' } })) {
      if (
        staticKeyName(property.field('key')) !== 'useSliceRendering' ||
        property
          .ancestors()
          .find((node) => node.kind() === 'call_expression')
          ?.id() !== call.id()
      )
        continue;
      const literal = property.parent();
      const container = literal?.parent();
      const supported =
        container?.kind() === 'arguments' ||
        (container?.kind() === 'pair' &&
          ['config', 'options', 'Labelmap'].includes(
            staticKeyName(container.field('key'))
          ));
      if (
        supported &&
        styleText(literal) &&
        !literal.find({ rule: { kind: 'comment' } }) &&
        run.edits.add(removeProperty(property))
      ) {
        noteRewritten(run, 'useSliceRendering', property);
        report(run, 'review', rendererNote, property);
      } else report(run, 'manual', rendererNote, property);
    }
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
  const imports = new PackageImports(run.rootNode, tools);
  rewritePresentation(run, calls, imports);
  checkKeyboard(run, calls);
  checkStrategies(run);
  reportInheritedMembers(run);
  checkOwnMemos(run, calls, pathOfEdit);
  const oldReads = moveStyleReads(run, calls, consumed, (at) =>
    imports.ensure('annotation', { at })
  );
  for (const call of calls.reverse()) {
    const fn = call.field('function');
    if (!fn) continue;
    const name =
      member(fn) ??
      (fn.kind() === 'identifier'
        ? toolsPath(fn)?.split('.').pop()
        : undefined);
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
          name !== 'init' &&
          !editNames.has(name) &&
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
    checkHistoryOption(run, path, call, pathOfEdit);
    checkRowLoop(run, path, call);
    checkLabelLookup(run, path, call);
    checkOverwriteMode(run, path, args);
    checkSurfaceConversion(run, path, call, args);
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
      // A sole eligible mask can become the initial target. Never choose
      // a replacement on behalf of a reader who has made a selection.
      if (
        /BrushTool|PaintFillTool|LabelmapBaseTool|ContourSegmentationTool/.test(
          source
        ) &&
        !/activeSegmentationId|setActiveSegmentation\b/.test(source)
      ) {
        report(
          run,
          'review',
          path +
            ': a single eligible segmentation is selected initially. Use context.forViewport(viewport).configure({ activeSegmentationId }) for an explicit choice. Hiding a mask never selects another',
          call
        );
      }
      continue;
    }
    if (moved || unsafe || !Object.prototype.hasOwnProperty.call(changes, path))
      continue;
    if (oldReads.has(styleReads[path]) && args.some(holdsValue)) continue;
    const use = (name: string) => imports.ensure(name, { at: call });
    const result =
      rewriteAnnotation(path, args, use) ??
      rewriteSegmentation(path, args, use);
    if (!result || !run.edits.add(result.edit ?? call.replace(result.text)))
      continue;
    const key = fn.field('property') ?? fn.field('index');
    if (key) run.handled.add(key.range().start.index);
    consumed.add(fn.range().start.index);
    noteRewritten(run, path, call);
    if (result.review) report(run, 'review', path + ': ' + result.review, call);
  }
  checkMaskRendering(run, calls);
  removeUnusedReceivers(run, consumed);
  if (!run.edits.add(...imports.edits()))
    throw new Error('cannot migrate overlapping tools imports');
}
