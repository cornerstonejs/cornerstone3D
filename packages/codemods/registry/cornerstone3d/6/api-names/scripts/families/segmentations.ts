import type { Node } from '../lib.ts';
import {
  declarationNodeOf,
  referencesOf,
  removeProperty,
  staticKeyName,
  unwrap,
  isPure,
} from '../lib.ts';
import { entryOf, noteRewritten, report } from '../rules.ts';
import type { Run } from '../rules.ts';
import { constValue } from './display-sets.ts';
import { field, fields, viewOf } from './display-targets.ts';
import type { Rewrite } from './display-targets.ts';
import { lockNote, readNote, deleteNote } from './history.ts';

const paletteKey = 'colorLUTOrIndex';
const eyes =
  'Use display.forViewport(viewport).setVisible(target, visible). Parent and child eyes are independent. To open both, pass [parent, child] or include all children for the entire segmentation.';
const readEye =
  readNote +
  ' Use view.inspect(target)?.eye for a local eye or visible for inherited visibility. Neither means the item is on this slice.';
const attach =
  'add the data once with segmentation.addSegmentations. Name its collection and choose representation on the viewport. Convert ' +
  paletteKey +
  ' to segment colors';
const remove =
  "Hide one segmentation with view.setVisible(target, false) or all eligible masks with view.setVisible(view.list('segmentation').map(row => row.target), false). Hiding preserves data and selector rows. Track removed rows separately in your panel";
const pane =
  'use display.forViewport(viewport). A viewport ID alone cannot identify its rendering engine';
const rows =
  "use view.list('segmentation') for eligible rows and wouldDraw for rendered rows";
const palette =
  'supply colors on segments or use view.setStyle({ segmentationId, segmentIndex }, { color })';
export const segmentationChanges: Record<string, string> = {
  'Types.SegmentationRepresentation':
    'use Types.DisplayInspection for a row from view.list or view.inspect',
  'Types.RepresentationStyle':
    'select Types.StyleByRepresentation for the representation, or type the argument to view.setStyle',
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
    'use display.forViewport(viewport) to change presentation. The view publishes its own changes',
  'segmentation.triggerSegmentationEvents.triggerSegmentationRepresentationRemoved':
    'change presentation with display.forViewport(viewport).setVisible(target, false)',
  'utilities.segmentation.thresholdSegmentationByRange':
    'use utilities.segmentation.thresholdVolumeByRange with explicit bounds and options',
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
  'segmentation.config.style.getStyle': pane,
  'segmentation.config.style.setStyle': pane,
  'segmentation.config.style.setRenderInactiveSegmentations': pane,
  'segmentation.config.style.getRenderInactiveSegmentations': pane,
  'segmentation.config.style.resetToGlobalStyle':
    'reset the appropriate view settings or use view.resetStyles()',
  'segmentation.config.color.setSegmentIndexColor': pane,
  'segmentation.config.color.getSegmentIndexColor': pane,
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
  'segmentation.removeAllSegmentationRepresentations': remove,
  'segmentation.state.removeAllSegmentationRepresentations': remove,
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

export function liftConfig(run: Run, arg?: Node) {
  const list = literal(arg);
  if (!list || list.kind() !== 'array') {
    if (arg) report(run, 'manual', configNote, arg);
    return;
  }
  for (const input of list
    .children()
    .filter((item) => item.isNamed() && item.kind() !== 'comment')) {
    const value = readValue(input);
    if (value?.kind() === 'object') {
      checkRows(run, value);
      checkRows(run, entryOf(value, 'config')?.entry.field('value'));
    }
    const obj = literal(input);
    if (obj?.kind() !== 'object') {
      report(run, 'manual', configNote, input);
      continue;
    }
    const property = entryOf(obj, 'config')?.entry;
    const top = fields(obj);
    const config = property?.field('value');
    const inner = fields(config, options);
    if (
      !top ||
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
      (choice.manual || top.activeSegmentIndex || inner?.activeSegmentIndex)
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

function target(id: Node, index?: Node) {
  return (
    '{ ' +
    field('segmentationId', id) +
    (index ? ', ' + field('segmentIndex', index) : '') +
    ' }'
  );
}

export const rewriteSegmentation: Rewrite = (path, args, display) => {
  if (!path.startsWith('segmentation.')) return;
  const [first, second, third, fourth] = args;
  const length = args.length;
  const setStyle =
    path === 'segmentation.config.style.setStyle' && length === 2;
  const getStyle =
    path === 'segmentation.config.style.getStyle' && length === 1;
  if (setStyle || getStyle) {
    const items = fields(first, [
      'viewportId',
      'segmentationId',
      'segmentIndex',
      'type',
    ]);
    if (!items) return;
    const { viewportId, segmentationId, segmentIndex, type } = items;
    const view = viewportId ? viewOf(display, viewportId) : display;
    // Preserve evaluation order. Never move a getter or a function call.
    if (
      !view ||
      (!segmentationId && (!type || segmentIndex)) ||
      Object.values(items).some(
        (value) =>
          value !== viewportId &&
          value.kind() !== 'shorthand_property_identifier' &&
          !isPure(value)
      )
    )
      return;
    const recipient = segmentationId
      ? target(segmentationId, segmentIndex)
      : type.text();
    const kind = segmentationId && type ? ', ' + type.text() : '';
    return {
      text: getStyle
        ? view + '.getStyle(' + recipient + kind + ')'
        : view + '.setStyle(' + recipient + ', ' + second.text() + kind + ')',
    };
  }
  const view = viewOf(display, first);
  if (!view) return;
  if (
    path === 'segmentation.config.style.setRenderInactiveSegmentations' &&
    length === 2
  ) {
    return {
      text:
        view +
        '.configure({ ' +
        field('renderInactiveSegmentations', second) +
        ' })',
    };
  }
  if (
    path === 'segmentation.config.style.getRenderInactiveSegmentations' &&
    length === 1
  ) {
    return { text: view + '.renderInactiveSegmentations' };
  }
  const explicit = path.match(
    /^segmentation\.add(Labelmap|Contour|Surface)RepresentationToViewport$/
  );
  if (
    length === 2 &&
    second.kind() === 'array' &&
    (explicit || path === 'segmentation.addSegmentationRepresentations')
  ) {
    const statement = first.parent()?.parent()?.parent();
    const owner =
      statement?.kind() === 'await_expression' ? statement.parent() : statement;
    if (owner?.kind() !== 'expression_statement') return;
    const entries = second.children().filter((item) => item.isNamed());
    if (entries.length !== 1) return;
    const item = fields(
      entries[0],
      explicit ? ['segmentationId'] : ['segmentationId', 'type']
    );
    if (
      !item?.segmentationId ||
      !(explicit || item.type) ||
      (item.type &&
        !isPure(item.type) &&
        item.type.kind() !== 'shorthand_property_identifier')
    )
      return;
    const representation = explicit
      ? "'" + explicit[1] + "'"
      : item.type.text();
    return {
      text:
        view +
        '.setRepresentation(' +
        target(item.segmentationId) +
        ', ' +
        representation +
        ')',
      review:
        'other compatible panes can also draw this segmentation. Set collections or scope to restrict it',
    };
  }
  if (
    path === 'segmentation.activeSegmentation.setActiveSegmentation' &&
    length === 2
  ) {
    return {
      text:
        view + '.configure({ ' + field('activeSegmentationId', second) + ' })',
    };
  }
  if (
    path === 'segmentation.config.color.setSegmentIndexColor' &&
    length === 4
  ) {
    return {
      text:
        view +
        '.setStyle(' +
        target(second, third) +
        ', { ' +
        field('color', fourth) +
        ' })',
    };
  }
  if (
    path === 'segmentation.config.color.getSegmentIndexColor' &&
    length === 3
  ) {
    return { text: view + '.getSegmentColor(' + target(second, third) + ')' };
  }
};
