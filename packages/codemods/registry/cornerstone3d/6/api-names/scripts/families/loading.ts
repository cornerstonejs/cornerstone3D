import {
  bracketKey,
  declarationNodeOf,
  isStableBinding,
  referencesOf,
  staticKeyName,
  topLevelCoreTypes,
  unwrap,
  viewportEvidence,
} from '../lib.ts';
import type { Node } from '../lib.ts';
import { pathOf, report } from '../rules.ts';
import type { Run, Rules } from '../rules.ts';
import { constValue } from './display-sets.ts';
import { classAround } from './display-targets.ts';

/**
 * The calls that load volumes and images and keep their names, but answer
 * differently. Nothing is rewritten: each entry is a decision that depends
 * on the data of the application.
 */

const core = '@cornerstonejs/core';
const tools = '@cornerstonejs/tools';
const nifti = '@cornerstonejs/nifti-volume-loader';
const polySeg = '@cornerstonejs/polymorphic-segmentation';

export const rules: Rules = {};

/** The path of a function of a package, also through one of its subpaths. */
function pathIn(node: Node | null | undefined, name: string) {
  const path = pathOf(node, name);
  if (path !== undefined) return path;
  const inner = pathOf(node, name + '/utilities');
  return inner === undefined ? undefined : 'utilities.' + inner;
}

/** The expression that a name holds, without `await` and parentheses. */
function valueOf(node?: Node | null, depth = 0): Node | undefined {
  if (!node || depth > 4) return;
  const inner = unwrap(node);
  if (inner.kind() === 'await_expression')
    return valueOf(
      inner.children().find((child) => child.isNamed()),
      depth + 1
    );
  if (inner.kind() !== 'identifier') return inner;
  return valueOf(constValue(inner), depth + 1);
}

/** Some 4D code handles every volume of a file. It names the split of the
 * images by time, or the scheme of the volumes that have dimension groups. */
const HANDLES_4D =
  /splitImageIdsBy4DTags|getDynamicVolumeInfo|cornerstoneStreamingDynamicImageVolume/;

function checkNifti(run: Run, call: Node) {
  if (
    pathOf(call.field('function'), nifti) !==
      'createNiftiImageIdsAndCacheMetadata' ||
    HANDLES_4D.test(run.rootNode.text())
  )
    return;
  report(
    run,
    'manual',
    'createNiftiImageIdsAndCacheMetadata: a 4D file gives the image ids of all its volumes, where 5.x gave the first one, and a 3D volume refuses them. Split them with utilities.splitImageIdsBy4DTags(imageIds) of the core. With more than one group, open imageIds as a cornerstoneStreamingDynamicImageVolume: volume, or one group as a 3D volume',
    call
  );
}

const TIME_DATA = new Set(
  [
    'getDataInTime',
    'generateImageFromTimeData',
    'updateVolumeFromTimeData',
  ].map((name) => 'utilities.dynamicVolume.' + name)
);

function checkTimeData(run: Run, call: Node) {
  const path = pathIn(call.field('function'), tools);
  if (!path || !TIME_DATA.has(path) || catchOf(call)) return;
  report(
    run,
    'review',
    path.split('.').pop() +
      ': it throws when a dimension group is missing or has not loaded a slice that it reads, where 5.x gave wrong numbers. Wait for DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED of each group, or leave that group out',
    call
  );
}

/** The `catch` that gets what a call throws, in the function of the call. */
export function catchOf(call: Node): Node | undefined {
  let node = call;
  for (const parent of call.ancestors()) {
    if (
      parent.kind() === 'try_statement' &&
      parent.field('body')?.id() === node.id()
    )
      return parent.field('handler') ?? undefined;
    if (/function|method_definition/.test(parent.kind())) return;
    node = parent;
  }
}

const VOLUME_TYPES = new Set([
  'IImageVolume',
  'IStreamingImageVolume',
  'IDynamicImageVolume',
  'ImageVolume',
  'BaseStreamingImageVolume',
  'StreamingImageVolume',
  'StreamingDynamicImageVolume',
]);
const VOLUME_CALL =
  /^(cache\.getVolume|volumeLoader\.(create\w*Volume\w*|loadVolume))$/;

/** Tell whether the file shows that an expression is a volume of the core. */
function isVolume(node?: Node | null): boolean {
  if (!node) return false;
  const inner = unwrap(node);
  if (inner.kind() === 'identifier') {
    const name = declarationNodeOf(inner);
    const type =
      name && isStableBinding(name) ? name.parent()?.field('type') : undefined;
    if (topLevelCoreTypes(type).some((item) => VOLUME_TYPES.has(item)))
      return true;
  }
  const value = valueOf(inner);
  return (
    value?.kind() === 'call_expression' &&
    VOLUME_CALL.test(pathOf(value.field('function'), core) ?? '')
  );
}

/** The casts, assertions and parentheses around an expression, as one node. */
function wrapped(node: Node): Node {
  let outer = node;
  for (;;) {
    const parent = outer.parent();
    if (!parent || unwrap(parent).id() !== unwrap(node).id()) return outer;
    outer = parent;
  }
}

/** The reads of the fields of a load status: `status.loaded`, a destructured
 * field, and both through a `const` that holds the status. */
function statusReads(status: Node, depth = 0): { name: string; node: Node }[] {
  const value = wrapped(status);
  const parent = value.parent();
  if (
    parent?.kind() === 'member_expression' &&
    parent.field('object')?.id() === value.id()
  )
    return [{ name: parent.field('property')?.text() ?? '', node: parent }];
  if (
    parent?.kind() !== 'variable_declarator' ||
    parent.field('value')?.id() !== value.id()
  )
    return [];
  const name = parent.field('name');
  if (name?.kind() === 'object_pattern')
    return name
      .children()
      .filter((part) => part.isNamed())
      .map((part) => ({
        name:
          part.kind() === 'pair_pattern'
            ? (staticKeyName(part.field('key')) ?? '')
            : part.text(),
        node: parent,
      }));
  if (name?.kind() !== 'identifier' || depth > 2 || !isStableBinding(name))
    return [];
  return referencesOf(name).flatMap((use) => statusReads(use, depth + 1));
}

/** Tell whether a statement reads a field named `loading`. A message that
 * says "loading" is no such read. */
function readsLoading(node: Node) {
  const statement = node
    .ancestors()
    .find((parent) => /_statement$|_declaration$/.test(parent.kind()));
  return !!statement?.find({
    rule: {
      any: [
        { kind: 'property_identifier', regex: '^loading$' },
        { kind: 'shorthand_property_identifier_pattern', regex: '^loading$' },
      ],
    },
  });
}

/** `loaded` no longer tells that a load has ended, only that it is whole. */
function checkLoaded(run: Run) {
  if (!run.rootNode.text().includes('loadStatus')) return;
  for (const status of run.rootNode.findAll({
    rule: {
      kind: 'member_expression',
      has: { field: 'property', regex: '^loadStatus$' },
    },
  })) {
    if (!isVolume(status.field('object'))) continue;
    const reads = statusReads(status);
    // Code that reads `loading` as well knows how the load ended.
    if (reads.some(({ name }) => name === 'loading')) continue;
    for (const { name, node } of reads)
      if (name === 'loaded' && !readsLoading(node))
        report(
          run,
          'review',
          'loadStatus.loaded: it is true only when every image has loaded. After a load with a failed image it is false, with loading false, where 5.x said true. To wait for the end of a load listen to IMAGE_VOLUME_LOADING_COMPLETED. It also fires when images failed. Both are false before the first load too, so !loading alone does not tell that a load has ended',
          node
        );
  }
}

/** A volume counts its frames itself. An assignment to a getter throws. */
function checkNumFrames(run: Run) {
  if (!run.rootNode.text().includes('numFrames')) return;
  for (const node of run.rootNode.findAll({
    rule: {
      any: [
        { kind: 'assignment_expression' },
        { kind: 'public_field_definition' },
      ],
    },
  })) {
    const target = node.field('left') ?? node.field('name');
    if (
      !['numFrames', 'this.numFrames'].includes(target?.text() ?? '') ||
      (target.kind() === 'identifier' && node.field('left')) ||
      !VOLUME_TYPES.has(pathOf(classAround(node)?.base, core) ?? '')
    )
      continue;
    report(
      run,
      'manual',
      'numFrames of a volume class: Cornerstone calculates it from the images now, and it has no setter. Delete this line',
      node
    );
  }
}

const LOCAL_VOLUME =
  /^volumeLoader\.(createLocalVolume|createLocalSegmentationVolume)$/;

/** The slices of an uncached volume have no other owner than its caller. */
function checkLocalVolume(run: Run, call: Node) {
  const path = pathOf(call.field('function'), core) ?? '';
  if (
    !LOCAL_VOLUME.test(path) ||
    /\b(releaseImages|removeImageLoadObject|purgeCache)\b/.test(
      run.rootNode.text()
    )
  )
    return;
  const prevents = call
    .field('arguments')
    .children()
    .map((arg) => valueOf(arg))
    .some(
      (arg) =>
        arg?.kind() === 'true' ||
        (arg?.kind() === 'object' &&
          arg
            .children()
            .some(
              (pair) =>
                pair.kind() === 'pair' &&
                staticKeyName(pair.field('key')) === 'preventCache' &&
                pair.field('value')?.kind() === 'true'
            ))
    );
  if (prevents)
    report(
      run,
      'review',
      'preventCache: the slices of the volume stay in the cache until the application lets them go, where 5.x could lose their voxels in a full cache. Call cache.releaseImages(volume.imageIds) when the volume is no longer used',
      call
    );
}

/** A labelmap made of contours can be a stack of images or a volume. */
function checkLabelmapData(run: Run, call: Node) {
  if (pathOf(call.field('function'), polySeg) !== 'computeLabelmapData') return;
  const awaited = call.parent();
  if (awaited?.kind() !== 'await_expression') return;
  let value = awaited;
  while (value.parent()?.kind() === 'parenthesized_expression')
    value = value.parent();
  const parent = value.parent();
  const isId = (name?: string) => name === 'volumeId';
  const pattern =
    parent?.kind() === 'variable_declarator' ? parent.field('name') : undefined;
  const reads =
    (parent?.kind() === 'member_expression' &&
      isId(parent.field('property')?.text())) ||
    (parent?.kind() === 'subscript_expression' && isId(bracketKey(parent))) ||
    (pattern?.kind() === 'object_pattern' &&
      pattern.text().includes('volumeId') &&
      !pattern.text().includes('imageIds'));
  if (reads)
    report(
      run,
      'review',
      'computeLabelmapData: it can give { imageIds, referencedImageIds } in place of { volumeId }, for a series without a cached volume and for one dimension group. Read both forms, or give the result to addSegmentations as it is',
      call
    );
}

/** The calls of a viewport that ask for another image, and the reads that
 * name the one on display. */
const REQUESTS = new Set([
  'setImageIdIndex',
  'scroll',
  'setFrameNumber',
  'seek',
]);
const SHOWN = new Set([
  'getCurrentImageId',
  'getViewReference',
  'getViewReferenceId',
]);

/** The receiver and name of a call such as `viewport.scroll(1)`. */
function memberCall(node?: Node | null) {
  if (node?.kind() !== 'call_expression') return;
  const fn = node.field('function');
  const object = fn?.kind() === 'member_expression' && fn.field('object');
  return object
    ? { object, method: fn.field('property')?.text() ?? '' }
    : undefined;
}

/** Two names of one binding that is never written. */
function sameBinding(a: Node, b: Node) {
  const [first, second] = [a, b].map((node) => {
    const inner = unwrap(node);
    const name = inner.kind() === 'identifier' && declarationNodeOf(inner);
    return name && isStableBinding(name) ? name.id() : undefined;
  });
  return first !== undefined && first === second;
}

/** A read right after a request, with no `await` between them, gave the new
 * image in 5.x. It gives the image on display until the new one is there. */
function checkShownImage(run: Run, call: Node) {
  const read = memberCall(call);
  if (
    !read ||
    !SHOWN.has(read.method) ||
    viewportEvidence(read.object) !== 'core'
  )
    return;
  let statement = call;
  while (
    statement.parent() &&
    !/^(statement_block|program)$/.test(statement.parent().kind())
  ) {
    statement = statement.parent();
    if (/function|method_definition/.test(statement.kind())) return;
  }
  for (let before = statement.prev(); before; before = before.prev()) {
    if (before.find({ rule: { kind: 'await_expression' } })) return;
    if (before.kind() !== 'expression_statement') continue;
    const request = memberCall(before.children()[0]);
    if (
      request &&
      REQUESTS.has(request.method) &&
      sameBinding(request.object, read.object)
    ) {
      report(
        run,
        'review',
        read.method +
          ' after ' +
          request.method +
          ': it names the image on display, which is the one before until the new image is there. ' +
          (request.method === 'scroll'
            ? 'Read it in a NEW_IMAGE listener'
            : 'Await ' + request.method + ' first') +
          ', or read getCurrentImageIdIndex() for the image that was asked for',
        call
      );
      return;
    }
  }
}

export function rewrite(run: Run) {
  if (!run.rootNode.text().includes('@cornerstonejs/')) return;
  for (const call of run.rootNode.findAll({
    rule: { kind: 'call_expression' },
  })) {
    checkNifti(run, call);
    checkTimeData(run, call);
    checkLocalVolume(run, call);
    checkLabelmapData(run, call);
    checkShownImage(run, call);
  }
  checkLoaded(run);
  checkNumFrames(run);
}
