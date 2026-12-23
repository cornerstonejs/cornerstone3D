import { cache, Enums as CoreEnums, utilities } from '@cornerstonejs/core';
import { released } from './lifetime';
import { hasNoDisplaySet } from '../internal/viewportDrawing';
import { resolveLabelmapForSegment } from '../stateManagement/segmentation/labelmapModel/normalizeLabelmapSegmentationData';
import { hasAmbiguousLabelmapFrame } from '../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { getAddOns } from '../config';
import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../types/AnnotationTypes';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { SegmentationRepresentations as Representation } from '../enums';
import {
  activeId,
  needsInitialSelection,
  onEligibilityChanged,
  rememberInitialSelection,
  forUnselectedPanes,
  isExcluded,
  editing,
  destination,
  drawsRepresentation,
  eye,
  eyesOpen,
  modeFor,
  preferredRepresentation,
  renderInactive,
} from './settings';
import {
  allowed,
  awaitedEntries,
  displayChanged,
  segmentationEntry,
  segmentationEntries,
  annotationEntry,
  checkWrite,
  getEntry,
  editEntry,
  protectedBy,
  refused,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import {
  matchAnnotation,
  matchRecord,
  matchSegmentation,
  scopeContext,
} from './scope';
import type { ScopeContext } from './scope';
import type {
  DisplayAction,
  DisplayDecision,
  DisplayInspection,
  TargetInspection,
  DisplayTarget,
} from './types';

type Viewport = Types.IViewport;

// One scope context lives for one render or query. All segment rows use the
// parent's scope and representation, but each keeps its own eye and style.
type Evaluation = ScopeContext & {
  membership?: Map<Entry, DisplayDecision>;
  active?: Entry;
};

export function segmentationOf(entry: Entry): Entry | undefined {
  for (let current = entry; current; current = current.parent) {
    if (
      current.target.segmentationId &&
      current.target.segmentIndex === undefined
    )
      return current;
  }
}

export function representationFor(
  viewport: Viewport,
  entry: Entry
): Representation | undefined {
  const segmentation = segmentationOf(entry);
  if (!segmentation) return;
  const preferred = preferredRepresentation(viewport, segmentation);
  if (preferred) return preferred;
  const { representationData: data, sourceRepresentation } =
    segmentation.data() as Segmentation;
  if (sourceRepresentation) return sourceRepresentation;
  if (data.Surface && viewport.type === 'volume3d')
    return Representation.Surface;
  if (data.Labelmap) return Representation.Labelmap;
  if (data.Contour) return Representation.Contour;
  if (data.Surface) return Representation.Surface;
}

/** Cache only within this render or query. Every child inherits its owner's
 * eligibility, even for a contour rendered from a different representation. */
export function membership(
  context: Evaluation,
  entry: Entry,
  _representation?: Representation
): DisplayDecision {
  if (!modeFor(context.viewport, entry.collectionId))
    return refused('collection');
  if (entry.target.collectionId) return allowed;
  if (isExcluded(context.viewport, entry))
    return { allowed: false, reason: 'scope', scopeKey: 'exclude' };
  // Only owner rows need to serve later requests for their children.
  const cache = entry.target.annotationUID
    ? undefined
    : (context.membership ??= new Map());
  const prior = cache?.get(entry);
  if (prior) return prior;
  let result: DisplayDecision =
    entry.parent && !entry.parent.target.collectionId
      ? membership(context, entry.parent)
      : allowed;
  if (result.allowed) {
    const value = entry.data();
    if (entry.target.annotationUID) {
      const record = value as Annotation;
      result = matchAnnotation(context, record);
      if (result.allowed)
        result = matchRecord(
          context,
          record.data?.segmentation ? 'contour' : 'annotation',
          record
        );
    } else if (entry.target.segmentIndex) {
      result = matchRecord(context, 'segment', value);
    } else {
      result = matchSegmentation(context, value as Segmentation);
      if (result.allowed) result = matchRecord(context, 'segmentation', value);
    }
  }
  cache?.set(entry, result);
  return result;
}

/** Resolve the stored target without changing the pane during a read. */
export function activeSegmentationEntry(
  context: Evaluation
): Entry | undefined {
  if ('active' in context) return context.active;
  const { viewport } = context;
  const entry = segmentationEntry(activeId(viewport));
  context.active =
    entry && membership(context, entry).allowed ? entry : undefined;
  return context.active;
}

/** The segments that a pane may draw now, by scope and eyes. Read from the
 * stored settings, so a change counts before the next render. */
export function visibleSegments(
  viewport: Viewport,
  owner: Entry
): ReadonlySet<Entry> {
  const context = scopeContext(viewport);
  const visible = new Set<Entry>();
  for (const segment of owner.children) {
    if (
      segment.target.segmentIndex &&
      eyesOpen(viewport, segment) &&
      membership(context, segment).allowed
    )
      visible.add(segment);
  }
  // A pending stroke shows a segment that has no row and no scope yet.
  for (const segment of awaitedEntries(owner))
    if (eyesOpen(viewport, segment)) visible.add(segment);
  return visible;
}

/** Count eligible masks before checking eyes and permissions. Never guess
 * between two masks or redirect an existing selection when an eye closes. */
export function selectInitialSegmentation(viewport: Types.IViewport) {
  if (
    released(viewport) ||
    !needsInitialSelection(viewport) ||
    hasNoDisplaySet(viewport)
  )
    return false;
  let context: Evaluation;
  let sole: Entry | undefined;
  for (const mask of segmentationEntries()) {
    context ??= scopeContext(viewport);
    if (!membership(context, mask).allowed) continue;
    if (sole) return false;
    sole = mask;
  }
  if (!sole) return false;
  rememberInitialSelection(viewport, sole.target.segmentationId);
  return true;
}

onEligibilityChanged(selectInitialSegmentation);

/** Finish selection in every pane before any observer can register a peer. */
export function selectInitialSegmentations(suppressEvents = false) {
  const changed: Types.IViewport[] = [];
  forUnselectedPanes((viewport) => {
    if (selectInitialSegmentation(viewport)) changed.push(viewport);
  });
  if (!suppressEvents) for (const viewport of changed) displayChanged(viewport);
}

function presentation(
  context: Evaluation,
  entry: Entry,
  representation?: Representation
): DisplayDecision {
  const { viewport } = context;
  if (!eyesOpen(viewport, entry)) return refused('hidden');
  const segmentation = segmentationOf(entry);
  if (segmentation) {
    if (
      representation !== Representation.Surface &&
      !renderInactive(viewport) &&
      activeSegmentationEntry(context) !== segmentation
    ) {
      return refused('inactive');
    }
    if (
      entry.target.annotationUID &&
      (entry.data() as Annotation).data?.segmentation &&
      representation &&
      representation !== Representation.Contour
    ) {
      return refused('representation');
    }
    const mask = segmentation.data() as Segmentation;
    // A 3D pane draws a surface, with or without an image. Labelmap or
    // contour data there waits for 'Surface', which converts it.
    if (!drawsRepresentation(viewport.type, representation))
      return refused('representation');
    if (
      representation === Representation.Contour &&
      mask.sourceRepresentation === Representation.Labelmap
    ) {
      const map = mask.representationData.Labelmap;
      if (
        (map.volumeId && cache.getVolume(map.volumeId)?.isDynamicVolume?.()) ||
        utilities.getImageDimensionGroup(
          map.referencedImageIds,
          map.referencedImageIds?.[0]
        )
      ) {
        return refused('representation');
      }
    }
    if (
      representation &&
      !mask.representationData[representation] &&
      !getAddOns()?.polySeg?.canComputeRequestedRepresentation(
        mask.segmentationId,
        representation
      )
    ) {
      return refused('representation');
    }
  }
  return allowed;
}

export function inspectTarget(
  entry: Entry,
  viewport?: Viewport
): TargetInspection | undefined {
  if (!entry) return;
  return {
    target: entry.target,
    collectionId: entry.collectionId,
    eye: eye(viewport, entry),
    locked: protectedBy(entry, 'locked'),
    readOnly: protectedBy(entry, 'readOnly'),
  };
}

export function describe(
  context: Evaluation,
  entry: Entry,
  eligibleOnly = false
): DisplayInspection | undefined {
  const { viewport } = context;
  const membershipResult = membership(context, entry);
  if (eligibleOnly && !membershipResult.allowed) return;
  const representation = representationFor(viewport, entry);
  const result = membershipResult.allowed
    ? presentation(context, entry, representation)
    : membershipResult;
  const row = inspectTarget(entry, viewport) as DisplayInspection;
  row.mode = modeFor(viewport, entry.collectionId);
  row.eligible = membershipResult.allowed;
  row.visible = row.wouldDraw = result.allowed;
  if ('reason' in result) row.reason = result.reason;
  if ('scopeKey' in result) row.scopeKey = result.scopeKey;
  if (representation) row.representation = representation;
  return row;
}

/** Layer on top of the spatial check shared by render and hit testing. */
export function filterFindings(viewport: Viewport, annotations: Annotation[]) {
  let context: Evaluation;
  return annotations.filter((annotation) => {
    const entry = annotationEntry(annotation.annotationUID);
    if (!entry) {
      // A projected cross-section belongs to a real segment but is never an
      // editable annotation. Recheck the segment while a new cut is pending.
      const parent = annotation.data?.segmentation as {
        segmentationId: string;
        segmentIndex: number;
      };
      const segment = parent && getEntry(parent);
      if (!segment) return annotation.isVisible !== false;
      context ??= scopeContext(viewport);
      return (
        representationFor(viewport, segment) === Representation.Contour &&
        membership(context, segment, Representation.Contour).allowed &&
        presentation(context, segment, Representation.Contour).allowed
      );
    }
    const representation = representationFor(viewport, entry);
    context ??= scopeContext(viewport);
    return (
      membership(context, entry, representation).allowed &&
      presentation(context, entry, representation).allowed
    );
  });
}

/** Programmatic operations have no pane-local scope or presentation. */
export function checkData(
  action: 'edit' | 'delete' | 'lock',
  target: DisplayTarget,
  stagedLocks?: ReadonlyMap<Entry, boolean>
): DisplayDecision {
  const entry = getEntry(target);
  if (!entry) return refused('noTarget');
  if (action === 'lock') {
    if (protectedBy(entry, 'readOnly')) return refused('readOnly');
    // Repeating an existing lock does not grant access to its descendants.
    // Only an explicit unlock in this same batch removes that restriction.
    for (let owner = entry.parent; owner; owner = owner.parent)
      if (owner.locked && stagedLocks?.get(owner) !== false)
        return refused('locked');
    return allowed;
  }
  return checkWrite(
    entry,
    action === 'delete' || (action === 'edit' && !!entry.target.annotationUID)
  );
}

export function check(
  viewport: Viewport,
  action: DisplayAction,
  target?: DisplayTarget,
  stagedLocks?: ReadonlyMap<Entry, boolean>
): DisplayDecision {
  if (released(viewport) || !editing(viewport))
    return refused('editingDisabled');
  if (
    action !== 'delete' &&
    action !== 'lock' &&
    (viewport.viewportStatus === CoreEnums.ViewportStatus.LOADING ||
      viewport.viewportStatus === CoreEnums.ViewportStatus.LOAD_FAILED)
  ) {
    return refused('imageUnavailable');
  }
  if (action === 'create') {
    const id = target?.collectionId ?? destination(viewport);
    if (!id) return refused('noDestination');
    const mode = modeFor(viewport, id);
    if (mode !== 'edit') return refused(mode ?? 'collection');
    const owner = getEntry({ collectionId: id });
    return owner ? checkWrite(owner) : allowed;
  }
  const drawing = action === 'paint' || action === 'addContour';
  const entry = target && (drawing ? editEntry(target) : getEntry(target));
  if (!entry) return refused('noTarget');
  if (drawing && !target.segmentIndex) {
    return refused('noTarget');
  }
  const mode = modeFor(viewport, entry.collectionId);
  if (mode !== 'edit') return refused(mode ?? 'collection');
  if (action === 'lock') {
    const decision = checkData('lock', target, stagedLocks);
    if (!decision.allowed || entry.target.collectionId) return decision;
    return membership(
      scopeContext(viewport),
      entry,
      representationFor(viewport, entry)
    );
  }
  const writable = checkWrite(
    entry,
    action === 'delete' || (action === 'edit' && !!entry.target.annotationUID)
  );
  if (!writable.allowed) return writable;
  const representation = representationFor(viewport, entry);
  const context = scopeContext(viewport);
  const match = membership(context, entry, representation);
  if (!match.allowed || action === 'delete') return match;
  const source = segmentationOf(entry)?.data() as Segmentation;
  if (
    (action === 'paint' || action === 'addContour') &&
    source?.sourceRepresentation &&
    source.sourceRepresentation !== representation
  )
    return refused('representation');
  if (
    (action === 'paint' && representation !== Representation.Labelmap) ||
    (action === 'addContour' && representation !== Representation.Contour)
  ) {
    return refused('representation');
  }
  if (action === 'paint' && source) {
    const layer = resolveLabelmapForSegment(source, target.segmentIndex);
    if (layer && !layer.volumeId && hasAmbiguousLabelmapFrame(layer, viewport))
      return refused('representation');
  }
  return presentation(context, entry, representation);
}

export function canChangeFrom(
  viewport: Viewport,
  target: DisplayTarget
): boolean {
  return check(viewport, 'edit', target).allowed;
}
