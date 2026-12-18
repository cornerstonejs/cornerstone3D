import { refreshOnce, outsideBatch } from '../stateManagement/batch';
import { Enums, eventTarget, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { Events, ChangeTypes, SegmentationRepresentations } from '../enums';
import type { Annotation } from '../types/AnnotationTypes';
import { cancelDrawing, leaveDrawing } from './drawing';
import { inputHeld } from '../eventListeners/pointerState';
import cancelActiveManipulations from '../store/cancelActiveManipulations';
import { filterByPosition } from '../utilities/planar/filterAnnotationsForDisplay';
import { showsInAnyOrientation } from '../utilities/planar/filterAnnotationsWithinSlice';
import {
  allEntries,
  annotationEntry,
  assertId,
  getEntry,
  segmentationEntries,
  resetTargets,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';
import {
  initializePane,
  addScopeKey,
  changeScope,
  collections,
  configure,
  editing,
  restore,
  destination,
  getStyle,
  readScope,
  whereFor,
  renderInactive,
  resetStyles,
  resetDefaultStyle,
  resetDefaultRepresentation,
  releaseSettings,
  resetSettings,
  setStyle,
  snapshot,
} from './settings';
import getToolGroupForViewport from '../store/ToolGroupManager/getToolGroupForViewport';
import { isContourToolRegistered } from '../tools/displayTools/Contour/contourDrawers';
import {
  unobserve,
  mountedViews,
  mountOf,
  resolveViewport,
  requireViewport as resolve,
} from './mounted';
import { defaultSegmentColor } from './colors';
import { scopeContext } from './scope';
import {
  activeSegmentationEntry,
  membership,
  check,
  checkData,
  describe,
  inspectTarget,
} from './evaluation';
import { leaveDrafts } from './draft';
import {
  cancelCollection,
  cancelInteractions,
  releaseInteractions,
} from './interactions';
import type {
  Display,
  ViewportDisplay,
  FindingKind,
  FindingTarget,
  TargetInspection,
  DisplayAction,
  DisplayInspection,
  DisplaySettings,
  DisplaySnapshot,
  DisplayTarget,
  ScopeRules,
  ViewportScope,
  ViewportSelector,
} from './types';

type Viewport = Types.IViewport;
const subscriptions = new Map<Viewport | undefined, Set<() => void>>();

function subscribe(
  viewport: Viewport | undefined,
  refresh: (event: Event) => void
) {
  const disposers = subscriptions.get(viewport) ?? new Set();
  subscriptions.set(viewport, disposers);
  const notify = (event: Event) => {
    // The viewport on a data event tells us where the edit began. Every
    // pane showing the item may need to refresh. Only settings have an owner.
    if (event.type === Events.DISPLAY_MODIFIED) {
      const { viewportId, renderingEngineId } =
        (event as CustomEvent).detail ?? {};
      if (
        (viewportId && viewportId !== viewport?.id) ||
        (renderingEngineId && renderingEngineId !== viewport?.renderingEngineId)
      )
        return;
    }
    if (viewport && event.type === Events.ANNOTATION_MODIFIED) {
      const { annotation, changeType } = (event as CustomEvent).detail ?? {};
      // Drag and statistics notifications dominate large panels. A reference
      // change still goes to both the old and the new pane. A record filter
      // may depend on the changed data, so do not suppress those events.
      if (
        annotation &&
        [
          ChangeTypes.HandlesUpdated,
          ChangeTypes.Interaction,
          ChangeTypes.StatsUpdated,
        ].includes(changeType)
      ) {
        const entry = annotationEntry(annotation.annotationUID);
        if (
          entry?.value === annotation &&
          !whereFor(viewport) &&
          !membership(scopeContext(viewport), entry).allowed
        )
          return;
      }
    }
    refreshOnce(notify, () => {
      if (disposers.has(dispose)) refresh(event);
    });
  };
  const dataEvents = [
    Events.TOOLGROUP_VIEWPORT_ADDED,
    Events.TOOLGROUP_VIEWPORT_REMOVED,
    Events.TOOL_MODE_CHANGED,
    Events.ANNOTATIONS_ADDED,
    Events.COLLECTION_REMOVED,
    Events.ANNOTATION_ADDED,
    Events.ANNOTATION_REMOVED,
    Events.ANNOTATION_MODIFIED,
    Events.ANNOTATION_LOCK_CHANGE,
    Events.ANNOTATION_VISIBILITY_CHANGE,
    Events.SEGMENTATION_ADDED,
    Events.SEGMENTATION_MODIFIED,
    Events.SEGMENTATION_REMOVED,
    Events.SEGMENTATION_DATA_MODIFIED,
    Events.DISPLAY_MODIFIED,
    Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
  ];
  const elementEvents = [
    Enums.Events.NEW_IMAGE,
    Enums.Events.CAMERA_MODIFIED,
    Enums.Events.DISPLAY_SETS_CHANGED,
    Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
  ];
  for (const name of dataEvents) eventTarget.addEventListener(name, notify);
  for (const name of elementEvents)
    viewport?.element?.addEventListener(name, notify);
  function dispose() {
    if (!disposers.delete(dispose)) return;
    for (const name of dataEvents)
      eventTarget.removeEventListener(name, notify);
    for (const name of elementEvents)
      viewport?.element?.removeEventListener(name, notify);
    if (!disposers.size) subscriptions.delete(viewport);
  }
  disposers.add(dispose);
  return dispose;
}

/**
 * Whether a contour below a segmentation or segment can draw, or undefined
 * when it has no contour. A contour can draw once its tool class is
 * registered. The contours of a segment mostly share one or two tools, so the
 * walk ends at the first contour that can draw: the contours of an imported
 * RTSTRUCT cost one contour per segment. Nothing is kept between queries,
 * because a contour can change its tool in place.
 */
function contoursCanDraw(
  entry: Entry,
  known: Map<Entry, boolean | undefined>
): boolean | undefined {
  if (known.has(entry)) return known.get(entry);
  let result: boolean | undefined;
  for (const child of entry.children) {
    const contour = child.target.annotationUID && (child.data() as Annotation);
    let drawn: boolean | undefined;
    if (contour?.data?.segmentation)
      drawn = isContourToolRegistered(contour.metadata.toolName);
    if (!drawn && child.children.size)
      drawn = contoursCanDraw(child, known) ?? drawn;
    if (drawn) {
      result = true;
      break;
    }
    if (drawn === false) result = false;
  }
  known.set(entry, result);
  return result;
}

/** A panel and a single-target query use the same decisions. Resolve the
 * camera, reference check and tool group once for the entire panel. The tool
 * group decides only for annotations that are not contours of a segmentation.
 * A contour of a segmentation needs only its tool class registered. */
function inspectEntries(
  viewport: Viewport,
  entries: Iterable<Entry>,
  eligibleOnly = false
) {
  const context = scopeContext(viewport);
  const mounted = mountOf(viewport);
  const group =
    mounted && getToolGroupForViewport(viewport.id, viewport.renderingEngineId);
  const rows: DisplayInspection[] = [];
  const positions = new Map<Annotation, DisplayInspection>();
  const drawable = new Map<Entry, boolean | undefined>();
  for (const entry of entries) {
    if (!entry) continue;
    const row = describe(context, entry, eligibleOnly);
    if (!row) continue;
    rows.push(row);
    const annotation =
      entry.target.annotationUID && (entry.data() as Annotation);
    // A segmentation draws its contours in every viewport, as it draws its
    // labelmap or surface, once their tool is registered. Any other
    // annotation needs its tool in the tool group of the viewport, in a mode
    // that draws. A segmentation or segment shown as contours draws nothing
    // when it has contours and none of them can draw. Every earlier reason,
    // as the eye, the scope or the representation, stays.
    if (mounted && row.visible) {
      let drawn = true;
      if (annotation) {
        const { toolName } = annotation.metadata;
        const mode = group?.getToolOptions(toolName)?.mode;
        drawn = annotation.data?.segmentation
          ? isContourToolRegistered(toolName)
          : !!mode && mode !== 'Disabled';
      } else if (row.representation === SegmentationRepresentations.Contour) {
        drawn = contoursCanDraw(entry, drawable) !== false;
      }
      if (!drawn) {
        row.wouldDraw = false;
        row.reason = 'tool';
      }
    }
    if (annotation && row.eligible && viewport.getReferenceViewableCheck)
      positions.set(annotation, row);
  }
  if (!positions.size) return rows;

  const onSlice = new Set(filterByPosition(viewport, [...positions.keys()]));
  const here = context.reference.viewPlaneNormal;
  for (const [annotation, row] of positions) {
    if (onSlice.has(annotation)) {
      row.position = 'onSlice';
      continue;
    }
    const there = annotation.metadata?.viewPlaneNormal;
    // A one-point annotation, as a Probe, has no plane of its own: off the
    // slice it is on another slice, in any orientation.
    const otherPlane =
      here &&
      there &&
      !showsInAnyOrientation(annotation) &&
      Math.abs(here.reduce((n, x, i) => n + x * there[i], 0)) < 0.999;
    row.position = otherPlane ? 'otherPlane' : 'otherSlice';
    row.wouldDraw = false;
    row.reason ??= 'position';
  }
  return rows;
}

/** This also powers bulk commands, without changing anything while enumerating. */
function* findings(kind?: FindingKind) {
  if (
    kind !== undefined &&
    !['annotation', 'contour', 'segmentation', 'segment'].includes(kind)
  )
    throw new Error('Unknown display category ' + kind);
  for (const entry of kind === 'segmentation'
    ? segmentationEntries()
    : allEntries()) {
    if (entry.target.collectionId) continue;
    if (kind === 'segment' && !entry.target.segmentIndex) continue;
    if (kind === 'annotation' || kind === 'contour') {
      if (
        !entry.target.annotationUID ||
        !!(entry.data() as Annotation).data?.segmentation !==
          (kind === 'contour')
      )
        continue;
    }
    yield entry;
  }
}

function listShared<K extends FindingKind>(
  kind?: K
): TargetInspection<FindingTarget<K>>[];
function listShared(kind?: FindingKind): TargetInspection[] {
  return Array.from(findings(kind), (entry) => inspectTarget(entry));
}

// The engine dispatches ELEMENT_DISABLED synchronously, before destroying
// the viewport. A later listener can still save its final presentation.
const closing = new WeakSet<Viewport>();
function snapshotOwner(selector: ViewportSelector) {
  const viewport = resolveViewport(selector);
  return viewport && !viewport.isDestroyed && closing.has(viewport)
    ? viewport
    : resolve(viewport ?? selector);
}

/** Bind once to a viewport instance. Two engines may use the same viewport ID. */
function forViewport(selector: ViewportSelector): ViewportDisplay {
  const viewport = snapshotOwner(selector);
  initializePane(viewport);
  const current = () => resolve(viewport);
  function list<K extends FindingKind>(
    kind?: K
  ): DisplayInspection<FindingTarget<K>>[];
  function list(kind?: FindingKind): DisplayInspection[] {
    return inspectEntries(current(), findings(kind), true);
  }
  const scope: ViewportScope = Object.freeze({
    get: () => readScope(current()),
    configure: (rules: ScopeRules) =>
      changeScope(current(), { kind: 'rules', rules }),
    exclude: (target: FindingTarget) =>
      changeScope(current(), { kind: 'exclude', target }),
    reset(...args: [FindingTarget?]) {
      // A missing target is a mistake, not a request to reset everything.
      if (args.length && !args[0])
        throw new Error('Expected a target. Call reset() for the whole scope');
      return changeScope(current(), { kind: 'reset', target: args[0] });
    },
  });
  return {
    get scope() {
      return scope;
    },
    resetStyles: () => resetStyles(current()),
    setDefaultStyle: (target, style) => setStyle(current(), target, style),
    resetDefaultStyle: (target, field) =>
      resetDefaultStyle(current(), target, field),
    getDefaultStyle: (target) => getStyle(current(), target),
    configure: (input: DisplaySettings) => configure(current(), input),
    resetDefaultRepresentation: () => resetDefaultRepresentation(current()),
    snapshot: (mode?: 'effective') => snapshot(snapshotOwner(viewport), mode),
    restore: (input: DisplaySnapshot) => restore(current(), input),
    get editing() {
      return editing(current());
    },
    get collections() {
      return { ...collections(current()) };
    },
    get renderInactiveSegmentations() {
      return renderInactive(current());
    },
    get drawTo() {
      return destination(current());
    },
    get activeSegmentationId() {
      return activeSegmentationEntry(scopeContext(current()))?.target
        .segmentationId;
    },
    inspect: (target: DisplayTarget) =>
      inspectEntries(current(), [getEntry(target)])[0],
    list,
    subscribe: (listener: (event: Event) => void) =>
      subscribe(current(), listener),
    check: (action: DisplayAction, target?: DisplayTarget) =>
      check(current(), action, target),
    cancel(options: { all?: boolean } = {}) {
      outsideBatch();
      if (!options.all && inputHeld()) return false;
      if (!editing(current())) return false;
      const element = viewport.element;
      const cancelled =
        !!cancelDrawing(viewport) ||
        (element &&
          !!cancelActiveManipulations(element, { keepAnnotation: false }));
      if (cancelled && !options.all) return true;
      return cancelInteractions(viewport, options.all) || !!cancelled;
    },
  };
}

/** Presentation policy and inspection belong to the live viewport instance. */
export const context: { readonly forViewport: typeof forViewport } =
  Object.freeze({ forViewport });

export const display: Display = {
  resetStyles: () => resetStyles(undefined),
  check: checkData,
  list: listShared,
  subscribe: (listener: (event: Event) => void) =>
    subscribe(undefined, listener),
  inspect: (target: DisplayTarget) => inspectTarget(getEntry(target)),
  cancel({ collectionId }: { collectionId: string }) {
    outsideBatch();
    assertId(collectionId);
    let changed = false;
    for (const viewport of mountedViews()) {
      if (
        cancelActiveManipulations(viewport.element, {
          collectionId,
          keepAnnotation: false,
        })
      )
        changed = true;
    }
    return cancelCollection(collectionId) || changed;
  },
  defaultSegmentColor,
  addScopeKey,
};

export function releaseDisplay(viewport: Viewport, disabling = false) {
  if (!viewport) return;
  for (const dispose of subscriptions.get(viewport) ?? []) dispose();
  leaveDrawing(viewport);
  leaveDrafts(viewport);
  unobserve(viewport);
  releaseInteractions(viewport);
  if (disabling) {
    closing.add(viewport);
    queueMicrotask(() => {
      closing.delete(viewport);
      releaseSettings(viewport);
    });
  } else {
    releaseSettings(viewport);
  }
}

export function resetDisplay() {
  for (const viewport of mountedViews()) {
    releaseDisplay(viewport);
  }
  for (const disposers of subscriptions.values()) {
    for (const dispose of disposers) dispose();
  }
  leaveDrafts();
  releaseInteractions();
  resetTargets();
  resetSettings();
  utilities.HistoryMemo.DefaultHistoryMemo.clear();
}
