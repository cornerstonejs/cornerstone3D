import { Enums, eventTarget, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { Events } from '../enums';
import type { Annotation } from '../types/AnnotationTypes';
import { leaveDrawing } from './drawing';
import { inputHeld } from '../eventListeners/pointerState';
import cancelActiveManipulations from '../store/cancelActiveManipulations';
import { filterByPosition } from '../utilities/planar/filterAnnotationsForDisplay';
import {
  allEntries,
  assertId,
  getEntry,
  segmentationEntries,
  resetTargets,
  setLocked,
  setReadOnly,
} from './targets';
import type { Entry } from './targets';
import {
  setHighlight,
  addScopeKey,
  collections,
  configure,
  destination,
  getStyle,
  renderInactive,
  resetStyles,
  releaseSettings,
  resetSettings,
  setStyle,
  setVisible,
  snapshot,
} from './settings';
import getToolGroupForViewport from '../store/ToolGroupManager/getToolGroupForViewport';
import { unobserve, mountedViews, mountOf, resolveViewport } from './mounted';
import { unload } from './unload';
import { defaultSegmentColor, segmentColor } from './colors';
import { scopeContext } from './scope';
import {
  activeSegmentationEntry,
  check,
  checkData,
  describe,
  inspectTarget,
} from './evaluation';
import { leaveDrafts } from './draft';
import {
  cancelCollection,
  cancelInteractions,
  previewFor,
  releaseInteractions,
  released,
} from './interactions';
import type {
  Display,
  ViewportDisplay,
  FindingKind,
  FindingTarget,
  TargetInspection,
  DisplayAction,
  DisplayInspection,
  DisplayRepresentation,
  StyleTarget,
  DisplaySettings,
  DisplayStyle,
  DisplayTarget,
  SegmentationTarget,
  SegmentTarget,
  ViewportSelector,
} from './types';

type Viewport = Types.IViewport;
const subscriptions = new Map<Viewport | undefined, Set<() => void>>();

function resolve(selector: ViewportSelector) {
  if (
    !selector ||
    typeof selector !== 'object' ||
    !selector.renderingEngineId
  ) {
    throw new Error('Use a viewport or its viewportId and renderingEngineId');
  }
  const viewport = resolveViewport(selector);
  if (!viewport?.id || released(viewport))
    throw new Error('Viewport is not enabled');
  return viewport;
}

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
    refresh(event);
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

/** A panel and a single-target query use the same decisions. Resolve the
 * camera, reference check and tool group once for the entire panel. */
function inspectEntries(viewport: Viewport, entries: Iterable<Entry>) {
  const context = scopeContext(viewport);
  const mounted = mountOf(viewport);
  const group =
    mounted && getToolGroupForViewport(viewport.id, viewport.renderingEngineId);
  const rows: DisplayInspection[] = [];
  const positions = new Map<Annotation, DisplayInspection>();
  for (const entry of entries) {
    if (!entry) continue;
    const row = describe(context, entry);
    rows.push(row);
    const annotation =
      entry.target.annotationUID && (entry.data() as Annotation);
    if (
      mounted &&
      row.visible &&
      (annotation || row.representation === 'Contour')
    ) {
      const name = annotation
        ? annotation.metadata.toolName
        : 'PlanarFreehandContourSegmentationTool';
      const mode = group?.getToolOptions(name)?.mode;
      if (!group || (annotation && !mode) || mode === 'Disabled') {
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
    const otherPlane =
      here &&
      there &&
      Math.abs(here.reduce((n, x, i) => n + x * there[i], 0)) < 0.999;
    row.position = otherPlane ? 'otherPlane' : 'otherSlice';
    row.wouldDraw = false;
    row.reason ??= 'position';
  }
  return rows;
}

/** This also powers bulk commands, without changing anything while enumerating. */
function* findings(kind?: FindingKind) {
  for (const entry of kind === 'segmentation'
    ? segmentationEntries()
    : allEntries()) {
    if (entry.target.collectionId) continue;
    if (kind === 'segment' && !entry.target.segmentIndex) continue;
    if (kind === 'measurement' || kind === 'contour') {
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

function settingsFor(viewport?: Viewport) {
  function current() {
    if (viewport && released(viewport))
      throw new Error('Viewport has been disabled');
    return viewport;
  }
  return {
    set: (settings: DisplaySettings) => configure(current(), settings, true),
    update: (patch: DisplaySettings) => configure(current(), patch),
    snapshot: (mode: 'overrides' | 'effective' = 'overrides') =>
      snapshot(current(), mode),
    setRepresentation: (
      target: SegmentationTarget,
      representation: DisplayRepresentation | null
    ) => configure(current(), { overrides: [{ target, representation }] }),
    setVisible: (
      target: DisplayTarget | readonly DisplayTarget[],
      visible: boolean | null
    ) => setVisible(current(), target, visible),
    setStyle: (
      target: StyleTarget,
      style: DisplayStyle | null,
      kind?: DisplayRepresentation
    ) => setStyle(current(), target, style, kind),
    getStyle: (target: StyleTarget, kind?: DisplayRepresentation) =>
      getStyle(current(), target, kind),
    resetStyles: () => resetStyles(current()),
    getSegmentColor: ({ segmentationId, segmentIndex }: SegmentTarget) =>
      segmentColor(current(), segmentationId, segmentIndex),
  };
}

/** Bind once to a viewport instance. Two engines may use the same viewport ID. */
function forViewport(selector: ViewportSelector): ViewportDisplay {
  const viewport = resolve(selector);
  const current = () => resolve(viewport);
  function list<K extends FindingKind>(
    kind?: K
  ): DisplayInspection<FindingTarget<K>>[];
  function list(kind?: FindingKind): DisplayInspection[] {
    return inspectEntries(current(), findings(kind)).filter(
      (row) => row.eligible
    );
  }
  return {
    ...settingsFor(viewport),
    setHighlight: (target: DisplayTarget, style: DisplayStyle | null) =>
      setHighlight(current(), target, style),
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
    get preview() {
      return previewFor(current());
    },
    cancel(options: { all?: boolean } = {}) {
      if (!options.all && inputHeld()) return false;
      const element = current().element;
      const cancelled =
        element &&
        !!cancelActiveManipulations(element, { keepAnnotation: false });
      if (cancelled && !options.all) return true;
      return cancelInteractions(viewport, options.all) || !!cancelled;
    },
  };
}

export const display: Display = {
  ...settingsFor(),
  check: checkData,
  list: listShared,
  subscribe: (listener: (event: Event) => void) =>
    subscribe(undefined, listener),
  inspect: (target: DisplayTarget) => inspectTarget(getEntry(target)),
  get collections() {
    return { ...collections() };
  },
  get renderInactiveSegmentations() {
    return renderInactive(undefined);
  },
  cancel({ collectionId }: { collectionId: string }) {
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
  forViewport,
  unload,
  defaultSegmentColor,
  addScopeKey,
  setLocked,
  setReadOnly,
};

export function releaseDisplay(viewport: Viewport) {
  if (!viewport) return;
  for (const dispose of subscriptions.get(viewport) ?? []) dispose();
  leaveDrawing(viewport);
  leaveDrafts(viewport);
  unobserve(viewport);
  releaseInteractions(viewport);
  releaseSettings(viewport);
}

export function resetDisplay() {
  for (const viewport of mountedViews()) {
    leaveDrafts(viewport, true);
    releaseDisplay(viewport);
  }
  for (const disposers of subscriptions.values()) {
    for (const dispose of disposers) dispose();
  }
  releaseInteractions();
  resetTargets();
  resetSettings();
  utilities.HistoryMemo.DefaultHistoryMemo.clear();
}
