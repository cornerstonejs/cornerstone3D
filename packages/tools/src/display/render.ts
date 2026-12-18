import { refreshOnce } from '../stateManagement/batch';
import { Enums, eventTarget, getEnabledElement } from '@cornerstonejs/core';
import {
  Events,
  SegmentationRepresentations as Representation,
} from '../enums';
import type {
  SegmentationRepresentation,
  Segmentation,
} from '../types/SegmentationStateTypes';
import { annotationRenderingEngine } from '../stateManagement/annotation/AnnotationRenderingEngine';
import { defaultSegmentationStateManager } from '../stateManagement/segmentation/SegmentationStateManager';
import { getSegmentationRepresentationDisplay } from '../stateManagement/segmentation/SegmentationRepresentationDisplayRegistry';
import { triggerSegmentationRender } from '../stateManagement/segmentation/SegmentationRenderingEngine';
import { isSegmentationOverlayCompatible } from '../stateManagement/segmentation/helpers/isSegmentationOverlayCompatible';
import {
  addDefaultSegmentationListener,
  removeSegmentationListener,
} from '../stateManagement/segmentation/segmentationEventManager';
import {
  activeSegmentationEntry,
  describe,
  membership,
  selectInitialSegmentation,
} from './evaluation';
import { observe, notifySurfaceRemoved } from './mounted';
import { scopeContext } from './scope';
import { getViewportDrawing } from '../internal/viewportDrawing';
import {
  explicitRepresentation,
  eyesOpen,
  initializePane,
  preferredRepresentation,
  styleFor,
} from './settings';
import {
  displayChanged,
  segmentationEntries,
} from '../stateManagement/records';
import type { Entry } from '../stateManagement/records';

const viewEvents = [
  Enums.Events.DISPLAY_SETS_CHANGED,
  Enums.Events.NEW_IMAGE,
  Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
];
const globalEvents = [
  Events.TOOLGROUP_VIEWPORT_ADDED,
  Events.TOOLGROUP_VIEWPORT_REMOVED,
  Events.TOOL_MODE_CHANGED,
  Events.ANNOTATIONS_ADDED,
  Events.ANNOTATION_ADDED,
  Events.ANNOTATION_REMOVED,
  Events.DISPLAY_MODIFIED,
  Events.SEGMENTATION_ADDED,
  Events.SEGMENTATION_MODIFIED,
  Events.SEGMENTATION_REMOVED,
];

/** Resolve placement once per frame. Pan, zoom and pointer moves reuse the
 * mounted actors. A change of source, group, kind or collection can retire them. */
export function bindDisplay(element: HTMLDivElement) {
  const viewport = getEnabledElement(element)?.viewport;
  if (!viewport) return;
  let previous = new Map<Entry, SegmentationRepresentation>();
  const refresh = (event?: Event) => {
    const detail = (event as CustomEvent)?.detail;
    // Data can be shared by many panes. Only a local display override has
    // a viewport owner. The originating viewport of an edit is informational.
    if (
      event?.type === Events.DISPLAY_MODIFIED &&
      ((detail?.viewportId && detail.viewportId !== viewport.id) ||
        (detail?.renderingEngineId &&
          detail.renderingEngineId !== viewport.renderingEngineId))
    )
      return;
    refreshOnce(refresh, () => {
      // A queued 3D mount can outlive the request while the renderer is busy.
      mount.pending.forEach((check) => check());
      annotationRenderingEngine.renderViewport(element);
      if (previous.size || !segmentationEntries().next().done)
        triggerSegmentationRender(viewport);
    });
  };
  // A registered mask may predate the pane's source or selected phase.
  // DISPLAY_MODIFIED already refreshes the pane when selection changes.
  const refreshSource = () => {
    if (selectInitialSegmentation(viewport)) displayChanged(viewport);
    else refresh();
  };
  const mount = {
    refresh,
    current: [] as SegmentationRepresentation[],
    cleanup: new Set<() => void>(),
    pending: new Set<() => void>(),
    reconcile() {
      const next = new Map<Entry, SegmentationRepresentation>();
      const mode = getViewportDrawing(viewport);
      const ready =
        mode !== 'empty' &&
        (!viewport.getDisplaySets || viewport.getDisplaySets().length);
      const geometryView =
        viewport.type === 'volume3d' &&
        (mode === 'empty' || mode === 'geometry3d');
      if ((ready || geometryView) && !segmentationEntries().next().done) {
        const context = scopeContext(viewport);
        const active = activeSegmentationEntry(context);
        for (const entry of segmentationEntries()) {
          const mask = entry.data() as Segmentation;
          const { segmentationId } = mask;
          const info = describe(context, entry);
          const type = info.representation;
          // A 3D pane without an image draws only a surface chosen for this
          // item or this pane, never one from the application default.
          if (
            !ready &&
            (type !== Representation.Surface ||
              !explicitRepresentation(viewport, entry))
          )
            continue;
          if (
            !type ||
            !info.visible ||
            !isSegmentationOverlayCompatible(viewport, segmentationId, type)
          )
            continue;
          const prior = previous.get(entry);
          const style = styleFor(viewport, entry, type);
          if (
            !mask.representationData[type] &&
            !preferredRepresentation(viewport, entry)
          )
            continue;
          const segments = {};
          for (const segment of entry.children) {
            const { segmentIndex } = segment.target;
            if (segmentIndex)
              segments[segmentIndex] = {
                visible:
                  membership(context, segment).allowed &&
                  eyesOpen(viewport, segment),
              };
          }
          const representation: SegmentationRepresentation = {
            segmentationId,
            type,
            active: entry === active,
            visible: true,
            segments,
            config: {
              blendMode: style.blendMode,
            },
          };
          if (prior?.type !== type) {
            addDefaultSegmentationListener(viewport, segmentationId, type);
            if (
              type === Representation.Labelmap &&
              mask.representationData.Labelmap
            ) {
              defaultSegmentationStateManager.updateLabelmapSegmentationImageReferences(
                viewport,
                segmentationId
              );
            }
          }
          next.set(entry, representation);
        }
      }
      const old = previous;
      previous = next;
      mount.current = Array.from(next.values());
      for (const [key, item] of old) {
        if (next.get(key)?.type === item.type) continue;
        removeSegmentationListener(item.segmentationId, item.type, viewport);
        getSegmentationRepresentationDisplay(item.type)?.removeRepresentation(
          viewport,
          item.segmentationId,
          true
        );
        if (item.type === Representation.Surface) notifySurfaceRemoved();
      }
    },
    dispose() {
      for (const event of viewEvents)
        element.removeEventListener(event, refreshSource);
      for (const event of globalEvents)
        eventTarget.removeEventListener(event, refresh);
      for (const item of previous.values()) {
        removeSegmentationListener(item.segmentationId, item.type, viewport);
      }
      if (mount.current.some((item) => item.type === Representation.Surface))
        notifySurfaceRemoved();
      previous.clear();
      mount.current = [];
    },
  };
  initializePane(viewport);
  observe(viewport, mount);
  if (viewport.type === Enums.ViewportType.VOLUME_3D) {
    // Geometry-only 3D views have no dynamic image volume to emit
    // VIEWPORT_DIMENSION_GROUP_CHANGED. A view-state change can still select
    // a different phase of the mask. Ignore ordinary camera movement.
    const group = () =>
      (viewport.getViewState() as { dimensionGroupNumber?: number })
        .dimensionGroupNumber;
    let previousGroup = group();
    const onCamera = () => {
      const next = group();
      if (previousGroup === next) return;
      previousGroup = next;
      refreshSource();
    };
    element.addEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
    mount.cleanup.add(() =>
      element.removeEventListener(Enums.Events.CAMERA_MODIFIED, onCamera)
    );
  }
  for (const event of viewEvents)
    element.addEventListener(event, refreshSource);
  for (const event of globalEvents)
    eventTarget.addEventListener(event, refresh);
  refreshSource();
}
