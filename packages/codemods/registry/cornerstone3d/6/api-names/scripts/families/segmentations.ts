import type { Node } from '../lib.ts';
import {
  castCoreTypes,
  declarationNodeOf,
  isCoreEnum,
  referencesOf,
  removeProperty,
  replaceStatement,
  statementOfCall,
  staticKeyName,
  topLevelCoreTypes,
  unwrap,
  viewportFamily,
} from '../lib.ts';
import { entryOf, noteRewritten, report } from '../rules.ts';
import type { Run } from '../rules.ts';
import { constValue } from './display-sets.ts';
import { typedSegmentationInput } from './display-types.ts';
import {
  field,
  fields,
  controls,
  viewportText,
  item,
  simple,
  styleText,
  rendererNote,
} from './display-targets.ts';
import type { Rewrite } from './display-targets.ts';
import { lockNote, readNote, deleteNote } from './history.ts';

const paletteKey = 'colorLUTOrIndex';
const eyes =
  'Use item.display.forViewport(viewport).setVisible(visible). Parent and child eyes are independent. In a batch set each intended eye, including the parent when needed.';
const readEye =
  readNote +
  ' Use view.inspect(target)?.eye for a local eye or visible for inherited visibility. Neither means the item is on this slice.';
const attach =
  'add data once with segmentation.addSegmentations. Choose a target when multiple masks arrive together. Every compatible viewport draws the type given there. For another type in one viewport use mask.display.forViewport(viewport).setRepresentation(type), or configure({ defaultRepresentation: type }) for all its masks. Convert ' +
  paletteKey +
  ' to segment colors. Rendering is automatic';
const remove =
  'To leave the mask out of one viewport use context.forViewport(viewport).scope.exclude({ segmentationId }). scope.reset({ segmentationId }) brings it back. To hide it and keep the row use mask.display.forViewport(viewport).setVisible(false). 5.x could make another mask active: choose the next target with configure({ activeSegmentationId }). Neither deletes data';
const removeAll =
  "5.x also emptied the segmentation state: use segmentation.removeAllSegmentations(). To keep the data, exclude the rows of view.list('segmentation') in each viewport in one batch, or close their eyes";
const pane =
  'use context.forViewport(viewport). A viewport ID alone cannot identify its rendering engine';
const style =
  'use item.display.forViewport(viewport) or item.display for a loaded mask or segment. For defaults use segmentation.setDefaultStyle(type, style) or context.forViewport(viewport).setDefaultStyle(type, style)';
const dataColor =
  'A display color leaves SEG export unchanged. For a stored edit use segmentation.updateSegment({ segmentationId, segmentIndex }, { color }), which is an undo step';
const rows =
  "use view.list('segmentation') for eligible rows and wouldDraw for rendered rows";
// setStyle without a viewport sets the shared display color, which
// segment.display.getColor() returns, so an export that reads it writes it.
const sharedColor =
  'An export that reads segment.display.getColor() writes a shared display color. For a stored edit use segmentation.updateSegment({ segmentationId, segmentIndex }, { color }), which is an undo step';
const palette =
  'Keep the palette in the application. Supply stored colors on segments or set segment.display.setStyle({ color }). ' +
  sharedColor;
export const segmentationChanges: Record<string, string> = {
  'Types.SegmentationRepresentation':
    'use Types.DisplayInspection for a row from view.list or view.inspect',
  'Types.RepresentationStyle':
    'select Types.StyleByRepresentation for the representation, or type the argument to item.display.setStyle',
  'segmentation.triggerSegmentationEvents.triggerSegmentationRemoved':
    'removeSegmentation publishes the removal event once. Remove a second notification',
  'segmentation.utilities.getViewportAssociatedToSegmentation':
    'specify the source viewport or use segmentation.state.getViewportsWithSegmentation',
  'segmentation.getCurrentLabelmapImageIdsForViewport':
    'use segmentation.state.getCurrentLabelmapImageIdsForViewport and pass the actual viewport',
  'segmentation.getLabelmapImageIdsForImageId':
    'use segmentation.state.getLabelmapImageIdsForImageId',
  'segmentation.defaultSegmentationStateManager':
    'read the segmentation through segmentation.state and change it with the public commands',
  'segmentation.state.getDefaultSegmentationStateManager':
    'read the segmentation through segmentation.state and change it with the public commands',
  'segmentation.state.destroy':
    'use unload({ segmentationId }) for one mask or segmentation.removeAllSegmentations() for session cleanup. Both release protected data',
  'segmentation.state.removeSegmentation':
    'use segmentation.removeSegmentation(segmentationId). ' + deleteNote,
  'segmentation.state.removeAllSegmentations':
    'use segmentation.removeAllSegmentations()',
  'segmentation.state.addSegmentations':
    'use segmentation.addSegmentations(inputs) and move config fields to the input',
  'segmentation.triggerSegmentationEvents.triggerSegmentationRepresentationModified':
    'use item.display.forViewport(viewport) to change presentation. The view publishes its own changes',
  'segmentation.triggerSegmentationEvents.triggerSegmentationRepresentationRemoved':
    'hide with item.display.forViewport(viewport).setVisible(false) or leave it out with context.forViewport(viewport).scope.exclude(target)',
  'utilities.segmentation.thresholdSegmentationByRange':
    "use segmentation.modifySegment(segment, 'remove', calculation) with a calculation that marks the voxels of the segment outside the range. thresholdVolumeByRange is no replacement: it adds every voxel in the range, also those of other segments",
  'utilities.segmentation.segmentContourAction':
    'compute the longest diameter with utilities.segmentation.getSegmentLargestBidirectional and hydrate the result with SegmentBidirectionalTool',
  'segmentation.segmentLocking.setSegmentIndexLocked': lockNote,
  'segmentation.segmentLocking.getLockedSegmentIndices':
    'filter the entries of segmentation.segments by display.inspect({ segmentationId, segmentIndex })?.locked',
  'segmentation.activeSegmentation.getActiveSegmentation': pane,
  'segmentation.getActiveSegmentation': pane,
  'segmentation.config.style.hasCustomStyle':
    'inspect the local style overrides in view.snapshot()',
  'segmentation.addDefaultSegmentationListener':
    'use view.subscribe to observe changes',
  'segmentation.addSegmentationListener':
    'use view.subscribe to observe changes',
  'segmentation.removeSegmentationListener':
    'call the disposer returned by view.subscribe',
  'segmentation.removeAllSegmentationListeners':
    'call the disposers returned by view.subscribe',
  'segmentation.state.updateLabelmapSegmentationImageReferences':
    'the renderer maintains image references automatically',
  'segmentation.segmentLocking.isSegmentIndexLocked':
    readNote + ' Read segmentation.get(id)?.segment(index)?.isLocked',
  'segmentation.activeSegmentation.setActiveSegmentation': pane,
  'segmentation.config.style.getStyle': style,
  'segmentation.config.style.setStyle': style,
  'segmentation.config.style.setRenderInactiveSegmentations': pane,
  'segmentation.config.style.getRenderInactiveSegmentations': pane,
  'segmentation.config.style.resetToGlobalStyle':
    'reset the appropriate view settings or use view.resetStyles()',
  'segmentation.config.color.setSegmentIndexColor': pane + '. ' + dataColor,
  'segmentation.config.color.getSegmentIndexColor':
    'read segment.display.forViewport(viewport).getColor() for the effective color',
  'segmentation.config.visibility.setSegmentIndexVisibility': eyes,
  'segmentation.config.visibility.getSegmentIndexVisibility': readEye,
  'segmentation.config.visibility.setSegmentationRepresentationVisibility':
    eyes,
  'segmentation.config.visibility.getSegmentationRepresentationVisibility':
    readEye,
  'segmentation.config.visibility.getHiddenSegmentIndices': rows,
  'segmentation.addSegmentationRepresentations': attach,
  'segmentation.removeSegmentationRepresentation': remove,
  'segmentation.removeSegmentationRepresentations': remove,
  'segmentation.removeAllSegmentationRepresentations': removeAll,
  'segmentation.state.removeAllSegmentationRepresentations': removeAll,
  'segmentation.state.removeSegmentationRepresentation': remove,
  'segmentation.state.getViewportIdsWithSegmentation':
    'ask for the actual viewports with segmentation.state.getViewportsWithSegmentation',
};
for (const method of [
  'addLabelmapRepresentationToViewport',
  'addLabelmapRepresentationToViewportMap',
  'addContourRepresentationToViewport',
  'addContourRepresentationToViewportMap',
  'addSurfaceRepresentationToViewport',
  'addSurfaceRepresentationToViewportMap',
]) {
  segmentationChanges['segmentation.' + method] = attach;
}
for (const method of [
  'removeLabelmapRepresentation',
  'removeContourRepresentation',
  'removeSurfaceRepresentation',
]) {
  segmentationChanges['segmentation.' + method] = remove;
  segmentationChanges['segmentation.state.' + method] = remove;
}
for (const method of [
  'getSegmentationRepresentations',
  'getSegmentationRepresentation',
  'getViewportSegmentations',
  'getViewportSegmentationRepresentations',
  'getSegmentationRepresentationsBySegmentationId',
  'getSegmentationRepresentationVisibility',
]) {
  segmentationChanges['segmentation.state.' + method] = rows;
}
for (const method of [
  'getColorLUT',
  'getNextColorLUTIndex',
  'addColorLUT',
  'removeColorLUT',
  'setColorLUT',
]) {
  segmentationChanges['segmentation.config.color.' + method] = palette;
  segmentationChanges['segmentation.state.' + method] = palette;
}

const options = [
  'segments',
  'label',
  'cachedStats',
  'fallbackLabel',
  'labelIsGenerated',
  'activeSegmentIndex',
  'segmentOrder',
  'predecessorImageId',
  'collectionId',
  'source',
  'readOnly',
];
const configNote =
  'segmentation.addSegmentations: move config fields beside segmentationId. Resolve spreads, unknown fields or duplicate keys first';

/** We can only edit a const handed exclusively to this input. A reference
 * in another expression might still need the old shape. */
function literal(node?: Node): Node | undefined {
  if (!node) return;
  const value = unwrap(node);
  if (value.kind() !== 'identifier') return value;
  const init = constValue(value);
  const name = init && declarationNodeOf(value);
  if (name && referencesOf(name).length === 1) return unwrap(init);
}

const activeNote =
  'segmentation.addSegmentations: replace per-segment active flags with one activeSegmentIndex on the segmentation';

function readValue(node?: Node): Node | undefined {
  if (!node) return;
  const value = unwrap(node);
  return value.kind() === 'identifier' ? constValue(value) : value;
}

/** A separate rows object can be shared. Diagnose the original key and
 * leave it to the application to choose who owns selection. */
function checkRows(run: Run, input?: Node) {
  if (!input) return;
  const container = readValue(input);
  if (container?.kind() !== 'object') return;
  const pair = entryOf(container, 'segments')?.entry;
  const rows = pair?.field('value') ?? pair;
  if (!rows) return;
  const direct = rows.kind() === 'object';
  const resolved = direct ? rows : readValue(rows);
  if (resolved?.kind() !== 'object') {
    report(
      run,
      'review',
      activeNote + '. Check the indirect segment rows, including active: false',
      rows
    );
    return;
  }
  for (const row of resolved.children().filter((node) => node.isNamed())) {
    const info = row.field('value') ?? row;
    if (direct && (info.kind() === 'object' || row.kind() === 'spread_element'))
      continue;
    const source = readValue(info);
    const flag =
      source?.kind() === 'object' && entryOf(source, 'active')?.entry;
    if (flag)
      report(
        run,
        'manual',
        activeNote + '. Remove active: false as well',
        flag
      );
    else if (!source || source.kind() !== 'object')
      report(run, 'review', activeNote + '. Check the indirect row', info);
  }
}

export function checkSegmentOptions(run: Run, path: string, arg?: Node) {
  if (!arg) return;
  const source = readValue(arg);
  const flag = source?.kind() === 'object' && entryOf(source, 'active')?.entry;
  const note =
    path +
    (path === 'segmentation.addSegment'
      ? ': remove active from the segment and pass { select: true } or { select: false } as the third argument'
      : ': remove active from the segment and use activeSegmentIndex on the segmentation');
  if (flag) report(run, 'manual', note, flag);
  else if (
    !source ||
    source.kind() !== 'object' ||
    source.children().some((value) => value.kind() === 'spread_element')
  ) {
    report(run, 'review', note + ' if present', arg);
  }
}

/** Return the literal with obsolete row flags removed. Keep the initial
 * choice on the segmentation. An ambiguous choice requires a decision. */
function segmentSelection(container: Node) {
  const pair = entryOf(container, 'segments')?.entry;
  const rows = pair?.field('value');
  if (!rows || rows.kind() !== 'object' || !/\bactive\b/.test(rows.text()))
    return;
  let selected: string | undefined;
  const seen = new Set<string>();
  const edits = [];
  const manual = { manual: true } as const;
  for (const row of rows.children().filter((child) => child.isNamed())) {
    const key = row.field('key');
    const index = key?.kind() === 'number' ? key.text() : staticKeyName(key);
    const obj = row.field('value');
    const info = fields(obj);
    if (!info || !index || !/^[1-9]\d*$/.test(index) || seen.has(index))
      return manual;
    seen.add(index);
    if (!info.active) continue;
    if (info.active.kind() === 'true') {
      if (selected) return manual;
      selected = index;
    } else if (info.active.kind() !== 'false') return manual;
    edits.push(removeProperty(entryOf(obj, 'active').entry));
  }
  if (!edits.length) return;
  const start = rows.range().start.index;
  let text = rows.text();
  for (const edit of edits.reverse()) {
    text =
      text.slice(0, edit.startPos - start) +
      edit.insertedText +
      text.slice(edit.endPos - start);
  }
  const before = selected ? 'activeSegmentIndex: ' + selected + ', ' : '';
  return {
    manual: false,
    pair,
    replacement: before + 'segments: ' + text,
  } as const;
}

// A spread of a known ID literal is common in 6.x. Check the source
// without editing shared objects. Unknown spreads can still hide config.
function hasFlatFields(value: Node, seen = new Set<number>()): boolean {
  const object = readValue(value);
  if (object?.kind() !== 'object' || seen.has(object.id())) return false;
  seen.add(object.id());
  for (const pair of object.children().filter((n) => n.isNamed())) {
    if (pair.kind() === 'comment') continue;
    if (pair.kind() === 'spread_element') {
      const spread = pair.children().find((n) => n.isNamed());
      if (!spread || !hasFlatFields(spread, seen)) return false;
      continue;
    }
    const key =
      pair.kind() === 'pair'
        ? staticKeyName(pair.field('key'))
        : pair.kind() === 'shorthand_property_identifier' && pair.text();
    if (!key || key === 'config') return false;
  }
  return true;
}

function mappedInput(list?: Node) {
  if (
    list?.kind() !== 'call_expression' ||
    list.field('function')?.field('property')?.text() !== 'map'
  )
    return;
  const callback = list
    .field('arguments')
    ?.children()
    .find((n) => n.isNamed());
  if (callback?.kind() !== 'arrow_function') return;
  const body = unwrap(callback.field('body'));
  if (body.kind() === 'object') return body;
}

export function liftConfig(run: Run, arg?: Node) {
  const list = literal(arg);
  const mapped = mappedInput(list);
  if (!mapped && (!list || list.kind() !== 'array')) {
    if (arg) report(run, 'manual', configNote, arg);
    return;
  }
  const inputs = mapped
    ? [mapped]
    : list
        .children()
        .filter((item) => item.isNamed() && item.kind() !== 'comment');
  for (const input of inputs) {
    const value = readValue(input);
    if (value?.kind() === 'object') {
      checkRows(run, value);
      checkRows(run, entryOf(value, 'config')?.entry.field('value'));
    }
    const obj = literal(input);
    if (obj?.kind() !== 'object') {
      if (!hasFlatFields(input) && !typedSegmentationInput(input)) {
        report(run, 'manual', configNote, input);
      }
      continue;
    }
    const property = entryOf(obj, 'config')?.entry;
    const top = fields(obj);
    const config = property?.field('value');
    const inner = fields(config, options);
    if (
      (!top && (property || !hasFlatFields(obj))) ||
      (property &&
        (!inner ||
          Object.keys(inner).some((key) => key in top) ||
          property.find({ rule: { kind: 'comment' } })))
    ) {
      if (
        property ||
        obj.children().some((child) => child.kind() === 'spread_element')
      )
        report(run, 'manual', configNote, property ?? obj);
      continue;
    }
    const nested = !!inner?.segments;
    const choice = segmentSelection(nested ? config : obj);
    if (
      choice &&
      (choice.manual ||
        !top ||
        top.activeSegmentIndex ||
        inner?.activeSegmentIndex)
    ) {
      report(run, 'manual', activeNote, property ?? obj);
      continue;
    }

    if (choice && !choice.manual && !nested) {
      if (run.edits.add(choice.pair.replace(choice.replacement)))
        noteRewritten(run, 'segmentation.activeSegmentIndex', choice.pair);
      else report(run, 'manual', activeNote, choice.pair);
    }
    if (!property) continue;
    let body = config.text();
    if (choice && !choice.manual && nested) {
      const start = config.range().start.index;
      body =
        body.slice(0, choice.pair.range().start.index - start) +
        choice.replacement +
        body.slice(choice.pair.range().end.index - start);
    }
    const content = body.slice(1, -1).trim().replace(/,$/, '');
    const edit = content ? property.replace(content) : removeProperty(property);
    if (run.edits.add(edit))
      noteRewritten(run, 'segmentation.addSegmentations config', property);
    else report(run, 'manual', configNote, property);
  }
}

/** Code after a statement on its line would end up in a line comment. */
function codeAfterOnLine(statement: Node) {
  const source = statement.getRoot().root().text();
  const end = statement.range().end.index;
  const lineEnd = source.indexOf('\n', end);
  const rest = source.slice(end, lineEnd < 0 ? undefined : lineEnd).trim();
  return rest !== '' && !rest.startsWith('//');
}

/** The type that a 5.x add call names, when it names one. */
function typeName(type: string) {
  return (
    type.match(/^(?:.*\.)?(Labelmap|Contour|Surface)$/)?.[1] ??
    type.match(/^['"`](Labelmap|Contour|Surface)['"`]$/)?.[1]
  );
}

/** Selecting a surface does not install the converter for a labelmap. */
export function checkSurfaceConversion(
  run: Run,
  path: string,
  call: Node,
  args: Node[]
) {
  if (
    path === 'segmentation.addSurfaceRepresentationToViewport' ||
    path === 'segmentation.addSurfaceRepresentationToViewportMap' ||
    (path === 'segmentation.addSegmentationRepresentations' &&
      args[1]?.kind() === 'array' &&
      args[1].children().some((entry) => {
        const type = fields(entry)?.type;
        return type && typeName(type.text()) === 'Surface';
      }))
  ) {
    report(
      run,
      'review',
      path +
        ": to convert a labelmap to a surface, import * as polySeg from '@cornerstonejs/polymorphic-segmentation' and initialize tools with { addons: { polySeg } }. An existing surface needs no conversion",
      call
    );
  }
}

/** The 5.x volume viewport types, which a 3D viewport has too. */
const sharedWith3D = new Set([
  'IVolumeViewport',
  'IBaseVolumeViewport',
  'BaseVolumeViewport',
]);

/** The text of a viewport id that is a string, or a const that holds one. */
function idText(node: Node): string | undefined {
  let inner = unwrap(node);
  if (inner.kind() === 'identifier') {
    const held = constValue(inner);
    if (!held) return;
    inner = unwrap(held);
  }
  return inner.kind() === 'string' ? inner.text().slice(1, -1) : undefined;
}

/** Two viewport ids are one: names of one declaration, or equal strings. */
function sameId(a: Node, b: Node) {
  const [left, right] = [unwrap(a), unwrap(b)];
  const declared = (node: Node) =>
    node.kind() === 'identifier' ||
    node.kind() === 'shorthand_property_identifier'
      ? declarationNodeOf(node)?.range().start.index
      : undefined;
  const first = declared(left);
  if (first !== undefined && first === declared(right)) return true;
  const text = idText(left);
  return text !== undefined && text === idText(right);
}

/** Whether the viewport inputs of the file, as of enableElement or
 * setViewports, give an id the 3D type. Undefined when none or they differ. */
function inputIs3D(id: Node): boolean | undefined {
  const found = new Set<boolean>();
  for (const object of id
    .getRoot()
    .root()
    .findAll({ rule: { kind: 'object' } })) {
    let value: Node | undefined;
    let type: Node | undefined;
    for (const child of object.children()) {
      if (
        child.kind() === 'shorthand_property_identifier' &&
        child.text() === 'viewportId'
      )
        value = child;
      if (child.kind() !== 'pair') continue;
      const key = staticKeyName(child.field('key'));
      if (key === 'viewportId') value = child.field('value');
      if (key === 'type' || key === 'viewportType') type = child.field('value');
    }
    const member = type && unwrap(type);
    const owner =
      member?.kind() === 'member_expression' ? member.field('object') : null;
    if (!value || !owner || !isCoreEnum(owner, 'ViewportType')) continue;
    if (!sameId(value, id)) continue;
    found.add(
      /^VOLUME_3D(_NEXT)?$/.test(member.field('property')?.text() ?? '')
    );
  }
  return found.size === 1 ? [...found][0] : undefined;
}

/** The id of `engine.getViewport(id)`, also through a const. */
function idOfViewport(viewport: Node): Node | undefined {
  let value = unwrap(viewport);
  if (value.kind() === 'identifier') {
    const held = constValue(value);
    if (!held) return;
    value = unwrap(held);
  }
  const callee =
    value.kind() === 'call_expression' ? value.field('function') : null;
  if (callee?.field('property')?.text() !== 'getViewport') return;
  return value
    .field('arguments')
    ?.children()
    .find((child) => child.isNamed());
}

/** The core types of a viewport expression: its casts, and the annotation
 * and the cast value of the declaration of a name. */
function typesOf(viewport: Node): string[] {
  const inner = unwrap(viewport);
  const holder =
    inner.kind() === 'identifier'
      ? declarationNodeOf(inner)?.parent()
      : undefined;
  const annotation = holder
    ?.children()
    .find((child) => child.kind() === 'type_annotation');
  return [
    ...castCoreTypes(viewport),
    ...topLevelCoreTypes(annotation),
    ...castCoreTypes(
      holder?.kind() === 'variable_declarator' ? holder.field('value') : null
    ),
  ];
}

/** The viewport of an id that viewportText accepts: `viewport.id`, or a
 * const that holds it. */
function viewportOfId(id: Node): Node | undefined {
  const value =
    id.kind() === 'identifier' && constValue(id) ? unwrap(constValue(id)) : id;
  return value.field('object') ?? undefined;
}

/**
 * Whether the viewport of a 5.x add call is a 3D viewport. Its input of
 * enableElement or setViewports in the file decides, then its type. A 5.x
 * volume viewport type tells nothing: a 3D viewport has it too. Undefined
 * when the file cannot tell.
 */
function isVolume3D(viewport: Node | undefined): boolean | undefined {
  if (!viewport) return undefined;
  const id = idOfViewport(viewport);
  const fromInput = id ? inputIs3D(id) : undefined;
  if (fromInput !== undefined) return fromInput;
  const family = viewportFamily(viewport);
  if (family === '3d') return true;
  if (family && !typesOf(viewport).some((name) => sharedWith3D.has(name)))
    return false;
  return undefined;
}

export const rewriteSegmentation: Rewrite = (path, args, use) => {
  if (!path.startsWith('segmentation.')) return;
  const [first, second, third, fourth] = args;
  const length = args.length;
  const write = path === 'segmentation.config.style.setStyle' && length === 2;
  if (
    write ||
    (path === 'segmentation.config.style.getStyle' && length === 1)
  ) {
    const options = fields(first, [
      'viewportId',
      'segmentationId',
      'segmentIndex',
      'type',
    ]);
    if (!options) return;
    const { viewportId, segmentationId, segmentIndex, type } = options;
    const viewport = viewportText(viewportId);
    const patch = write && styleText(second);
    if (
      (viewportId && !viewport) ||
      (!segmentationId && (!type || segmentIndex)) ||
      Object.values(options).some(
        (value) => value !== viewportId && !simple(value)
      ) ||
      (write && (!patch || !simple(second)))
    )
      return;
    let text: string;
    if (segmentationId) {
      const target = item(use, segmentationId, segmentIndex, viewport);
      const kind = type?.text() ?? '';
      text = write
        ? target + '.setStyle(' + patch + (kind ? ', ' + kind : '') + ')'
        : target + '.getStyle(' + kind + ')';
    } else {
      const defaults = controls(use, viewport) ?? use('segmentation');
      text =
        defaults +
        (write ? '.setDefaultStyle(' : '.getDefaultStyle(') +
        type.text() +
        (write ? ', ' + patch : '') +
        ')';
    }
    return {
      text,
      review:
        write && patch !== second.text()
          ? rendererNote
          : write && segmentationId
            ? 'Apply item styles after registration. For future masks use setDefaultStyle or initialize appearance on import'
            : undefined,
    };
  }
  const viewport = viewportText(first);
  if (!viewport) return;
  if (
    path === 'segmentation.config.style.setRenderInactiveSegmentations' &&
    length === 2
  ) {
    return {
      text:
        controls(use, viewport) +
        '.configure({ ' +
        field('renderInactiveSegmentations', second) +
        ' })',
    };
  }
  if (
    path === 'segmentation.config.style.getRenderInactiveSegmentations' &&
    length === 1
  ) {
    return { text: controls(use, viewport) + '.renderInactiveSegmentations' };
  }
  const explicit = path.match(
    /^segmentation\.add(Labelmap|Contour|Surface)RepresentationToViewport$/
  );
  if (
    length === 2 &&
    second.kind() === 'array' &&
    (explicit || path === 'segmentation.addSegmentationRepresentations')
  ) {
    const call = first.parent()?.parent();
    const owner = call && statementOfCall(call)?.statement;
    if (!owner || codeAfterOnLine(owner)) return;
    const entries = second.children().filter((node) => node.isNamed());
    if (entries.length !== 1) return;
    const entry = fields(
      entries[0],
      explicit ? ['segmentationId'] : ['segmentationId', 'type']
    );
    if (
      !entry?.segmentationId ||
      !(explicit || entry.type) ||
      !Object.values(entry).every(simple)
    )
      return;
    // 6.0 draws the data in every viewport in scope. A call per viewport
    // would pin it there, so it goes, and a comment says what it did.
    const receiver = call.field('function')?.field('object')?.text();
    const mask =
      (receiver ?? 'segmentation') +
      '.get(' +
      entry.segmentationId.text() +
      ')?.display.forViewport(' +
      viewport +
      ')';
    const name = explicit ? explicit[1] : typeName(entry.type.text());
    const added = name
      ? 'as a ' + name
      : 'with the type in `' + entry.type.text() + '`';
    const lines = [
      `// 5.x added this segmentation here ${added}. 6.0 draws it in every viewport in scope.`,
      `// Only if this viewport needs another type: ${mask}.setRepresentation(type)`,
    ];
    // A 3D viewport shows a labelmap or contours only as a surface. Where
    // the file cannot tell the viewport's type, the line says if.
    if (name === 'Labelmap' || name === 'Contour') {
      const surface = `${mask}.setRepresentation('Surface')`;
      const threeD = isVolume3D(viewportOfId(first));
      if (threeD)
        lines.push(`// A 3D viewport shows it only as a surface: ${surface}`);
      else if (threeD === undefined)
        lines.push(
          `// If this is a 3D viewport, it shows the segmentation only as a surface: ${surface}`
        );
    }
    return {
      text: '',
      edit: replaceStatement(first.getRoot().root(), owner, () => lines),
      review:
        "the call is removed and a comment left in its place. Register the data first: every viewport in scope draws the type given to addSegmentations. Use scope to restrict it, and select the active segmentation explicitly when several qualify. If this viewport needs another type, use mask.display.forViewport(viewport).setRepresentation(type). A 3D viewport shows a labelmap or contours only as a surface: choose 'Surface' there",
    };
  }
  if (
    path === 'segmentation.activeSegmentation.setActiveSegmentation' &&
    length === 2
  ) {
    return {
      text:
        controls(use, viewport) +
        '.configure({ ' +
        field('activeSegmentationId', second) +
        ' })',
    };
  }
  if (!args.slice(1).every(simple)) return;
  if (
    path === 'segmentation.config.color.setSegmentIndexColor' &&
    length === 4
  ) {
    return {
      text:
        item(use, second, third, viewport) +
        '.setStyle({ ' +
        field('color', fourth) +
        ' })',
      review: dataColor,
    };
  }
  if (
    path === 'segmentation.config.color.getSegmentIndexColor' &&
    length === 3
  ) {
    return { text: item(use, second, third, viewport) + '.getColor()' };
  }
};
