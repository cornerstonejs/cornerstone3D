import { refreshOnce } from '../stateManagement/batch';
import {
  Enums,
  eventTarget,
  getEnabledElement,
  type Types,
} from '@cornerstonejs/core';
import {
  Events,
  SegmentationRepresentations as Representation,
} from '../enums';
import type {
  SegmentationRepresentation,
  Segmentation,
} from '../types/SegmentationStateTypes';
import { annotationRenderingEngine } from '../stateManagement/annotation/AnnotationRenderingEngine';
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
import { removeRetiredMaskVolumes } from '../stateManagement/segmentation/labelmapModel/maskImageLifetime';
import { scopeContext } from './scope';
import { drawsVolume, getViewportDrawing } from '../internal/viewportDrawing';
import {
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
      // A 3D pane draws with or without an image, and inspect() says what.
      // Any other pane waits for its source.
      const ready =
        viewport.type === 'volume3d' ||
        (getViewportDrawing(viewport) !== 'empty' &&
          (!viewport.getDisplaySets || viewport.getDisplaySets().length));
      if (ready && !segmentationEntries().next().done) {
        const context = scopeContext(viewport);
        const active = activeSegmentationEntry(context);
        for (const entry of segmentationEntries()) {
          const mask = entry.data() as Segmentation;
          const { segmentationId } = mask;
          const info = describe(context, entry);
          const type = info.representation;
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
          if (prior?.type !== type)
            addDefaultSegmentationListener(viewport, segmentationId, type);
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
      removeRetiredMaskVolumes();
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
  followTimePoint(viewport, refreshSource, mount.cleanup);
  for (const event of viewEvents)
    element.addEventListener(event, refreshSource);
  for (const event of globalEvents)
    eventTarget.addEventListener(event, refresh);
  refreshSource();
}

/**
 * Tells when a pane goes to another time point without a new image and without
 * VIEWPORT_DIMENSION_GROUP_CHANGED, which only a pane with a 4D image volume
 * fires. A pane of the CT alone, a layer that is drawn from its images and a 3D
 * pane of surfaces still show the masks of that time point: the one that their
 * view state names, or else that of the volume that the playback moves.
 */
function followTimePoint(
  viewport: Types.IViewport,
  refresh: () => void,
  cleanup: Set<() => void>
) {
  const { element } = viewport;
  const named = () =>
    (viewport.getViewState?.() as { dimensionGroupNumber?: number } | undefined)
      ?.dimensionGroupNumber;
  let previous = named();
  const onCamera = () => {
    const next = named();
    if (previous === next) return;
    previous = next;
    refresh();
  };
  const onPlayback = (event: Event) => {
    const { volumeId } = (event as CustomEvent).detail ?? {};
    if (named() === undefined && !drawsVolume(viewport, volumeId)) refresh();
  };

  element.addEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
  eventTarget.addEventListener(
    Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
    onPlayback
  );
  cleanup.add(() => {
    element.removeEventListener(Enums.Events.CAMERA_MODIFIED, onCamera);
    eventTarget.removeEventListener(
      Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
      onPlayback
    );
  });
}
