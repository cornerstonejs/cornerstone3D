import type { Types } from '@cornerstonejs/core';
import { mountOf, uniqueViewport } from '../../display/mounted';
import {
  triggerEvent,
  eventTarget,
  Enums,
  getRenderingEngines,
  getEnabledElementByViewportId,
} from '@cornerstonejs/core';
import {
  SegmentationRepresentations,
  Events as csToolsEvents,
} from '../../enums';

import type { SegmentationRenderedEventDetail } from '../../types/EventTypes';
import { getSegmentation } from './getSegmentation';
import { getSegmentationRepresentations } from './getSegmentationRepresentation';
import type { SegmentationRepresentation } from '../../types/SegmentationStateTypes';
import { addTool } from '../../store/addTool';
import { state } from '../../store/state';
import PlanarFreehandContourSegmentationTool from '../../tools/annotation/PlanarFreehandContourSegmentationTool';
import { getToolGroupForViewport } from '../../store/ToolGroupManager';
import { addDefaultSegmentationListener } from './segmentationEventManager';
import { annotationRenderingEngine } from '../annotation/AnnotationRenderingEngine';
import { getSegmentationRepresentationDisplay } from './SegmentationRepresentationDisplayRegistry';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'stateManagement.segmentation.SegmentationRenderingEngine'
);

const planarContourToolName = PlanarFreehandContourSegmentationTool.toolName;

/**
 * SegmentationRenderingEngine is a class that is responsible for rendering
 * segmentations. It will render the segmentation based on the segmentation data
 * and their configurations. Note: This is a Singleton class and should not be
 * instantiated directly. To trigger a render for all the segmentations, you can use:
 *
 */
class SegmentationRenderingEngine {
  private _needsRender = new Set<string | Types.IViewport>();
  private _inProgress = new WeakSet<Types.IViewport>();
  private _again = new WeakSet<Types.IViewport>();
  private _animationFrameSet = false;
  private _animationFrameHandle: number | null = null;
  public hasBeenDestroyed: boolean;

  /**
   * Renders the segmentations on the specified viewport or all viewports that has
   * some sort of segmentation representation.
   *
   * @param viewportId - The ID of the viewport to render the segmentations on. If not provided, segmentations will be rendered on all viewports.
   */
  public renderSegmentationsForViewport(
    viewportId?: string | Types.IViewport
  ): void {
    const viewportIds = viewportId
      ? [
          typeof viewportId === 'string'
            ? (uniqueViewport(viewportId) ?? viewportId)
            : viewportId,
        ]
      : this._getViewportsForSegmentation();
    this._setViewportsToBeRenderedNextFrame(viewportIds);
  }

  /**
   * Renders the segmentation with the specified ID.
   *
   * @param segmentationId - The ID of the segmentation to render.
   */
  public renderSegmentation(segmentationId: string): void {
    const viewportIds = this._getViewportsForSegmentation(segmentationId);
    this._setViewportsToBeRenderedNextFrame(viewportIds);
  }

  _getAllViewports = () => {
    const renderingEngine = getRenderingEngines();
    return renderingEngine.flatMap((renderingEngine) =>
      renderingEngine.getViewports()
    );
  };

  _getViewportsForSegmentation(segmentationId?: string): Types.IViewport[] {
    return this._getAllViewports().filter(
      (viewport) =>
        getSegmentationRepresentations(viewport, { segmentationId })?.length
    );
  }

  /**
   *  _throwIfDestroyed Throws an error if trying to interact with the `RenderingEngine`
   * instance after its `destroy` method has been called.
   */
  private _throwIfDestroyed() {
    if (this.hasBeenDestroyed) {
      throw new Error(
        'this.destroy() has been manually called to free up memory, can not longer use this instance. Instead make a new one.'
      );
    }
  }

  /**
   * Flags the viewports for the next animation frame. The flags are a set, so
   * many requests for one viewport before a frame cause one render of that
   * viewport. A request made while a frame renders goes into the set for the
   * frame after it, because `_renderFlaggedSegmentations` takes and clears the
   * set before it renders.
   */
  private _setViewportsToBeRenderedNextFrame(
    viewportIds: Array<string | Types.IViewport>
  ) {
    // Add the viewports to the set of flagged viewports
    viewportIds.forEach((viewportId) => {
      this._needsRender.add(viewportId);
    });
    // Render any flagged viewports
    this._render();
  }

  /**
   *  _render Sets up animation frame if necessary
   */
  private _render() {
    // If we have segmentations that need rendering and we have not already
    // set the RAF callback to run on the next frame.
    if (this._needsRender.size > 0 && this._animationFrameSet === false) {
      this._animationFrameHandle = window.requestAnimationFrame(
        this._renderFlaggedSegmentations
      );

      // Set the flag that we have already set up the next RAF call.
      this._animationFrameSet = true;
    }
  }

  private _renderFlaggedSegmentations = () => {
    this._throwIfDestroyed();

    // Take and clear the flags before the render, so that a request made
    // during the render is kept for the next frame
    const viewportIds = Array.from(this._needsRender);
    this._needsRender.clear();

    // Allow RAF to be called again
    this._animationFrameSet = false;
    this._animationFrameHandle = null;

    viewportIds.forEach((viewportId) => {
      // A viewport that throws must not skip the other viewports of the frame,
      // because the set is already cleared and they would not render again.
      try {
        this._triggerRender(viewportId);
      } catch (error) {
        cs3dLogger.error(error);
      }
    });
  };

  _triggerRender(target: string | Types.IViewport) {
    const viewport =
      typeof target === 'string'
        ? getEnabledElementByViewportId(target)?.viewport
        : target;
    if (!viewport || viewport.isDestroyed) return;
    if (this._inProgress.has(viewport)) {
      this._again.add(viewport);
      return;
    }
    const mount = mountOf(viewport);
    mount?.reconcile();
    const segmentationRepresentations =
      getSegmentationRepresentations(viewport);
    if (!segmentationRepresentations?.length) return;
    this._inProgress.add(viewport);

    // Render each segmentationData, in each viewport
    const segmentationRenderList = segmentationRepresentations.map(
      async (representation: SegmentationRepresentation) => {
        const { segmentationId, type } = representation;
        const display = getSegmentationRepresentationDisplay(type);
        const segmentation = getSegmentation(segmentationId);
        if (!segmentation || !display) return;
        if (type === SegmentationRepresentations.Contour)
          this._addPlanarFreeHandToolIfAbsent(viewport);
        const exists = !!segmentation.representationData[type];
        await display.render(viewport, representation);
        if (
          viewport.isDestroyed ||
          mount !== mountOf(viewport) ||
          !getSegmentation(segmentationId)
        )
          return;
        if (!exists)
          addDefaultSegmentationListener(viewport, segmentationId, type);
        return { segmentationId, type };
      }
    );

    Promise.allSettled(segmentationRenderList).then((results) => {
      this._inProgress.delete(viewport);
      if (viewport.isDestroyed || mount !== mountOf(viewport)) return;
      if (this._again.delete(viewport)) {
        this.renderSegmentationsForViewport(viewport);
      }
      const segmentationDetails = results.flatMap((result) => {
        if (result.status === 'rejected') {
          cs3dLogger.error(result.reason);
          return [];
        }
        return result.value ? [result.value] : [];
      });
      if (!segmentationDetails.length) return;

      function onSegmentationRender(evt: Types.EventTypes.ImageRenderedEvent) {
        const { element, viewportId } = evt.detail;

        element.removeEventListener(
          Enums.Events.IMAGE_RENDERED,
          onSegmentationRender as EventListener
        );

        function announce(details: typeof segmentationDetails) {
          if (viewport.isDestroyed || mount !== mountOf(viewport)) return;
          details.forEach((detail) => {
            const eventDetail: SegmentationRenderedEventDetail = {
              viewportId,
              renderingEngineId: viewport.renderingEngineId,
              segmentationId: detail.segmentationId,
              type: detail.type,
            };

            triggerEvent(eventTarget, csToolsEvents.SEGMENTATION_RENDERED, {
              ...eventDetail,
            });
          });
        }

        if (viewport.isDestroyed || mount !== mountOf(viewport)) return;
        const isContour = (detail: (typeof segmentationDetails)[number]) =>
          detail.type === SegmentationRepresentations.Contour;
        announce(segmentationDetails.filter((detail) => !isContour(detail)));
        // The annotation render that this image render requests draws the
        // contours. Their event waits for it, so they are on screen then.
        const contours = segmentationDetails.filter(isContour);
        if (contours.length)
          annotationRenderingEngine.afterNextRender(element, () =>
            announce(contours)
          );
      }

      // For all viewports, trigger a re-render
      const element = viewport.element;
      element.addEventListener(
        Enums.Events.IMAGE_RENDERED,
        onSegmentationRender as EventListener
      );

      // Render the viewport
      viewport.render();
    });
  }

  /**
   * Registers the freehand contour tool, which draws cuts and imported
   * contours in every viewport. A tool group without the tool gets it in
   * passive mode, as in 5.x, so that its viewports keep selecting and editing
   * contours. Drawing does not need the tool group.
   */
  _addPlanarFreeHandToolIfAbsent(viewport) {
    if (!(planarContourToolName in state.tools)) {
      addTool(PlanarFreehandContourSegmentationTool);
    }
    const toolGroup = getToolGroupForViewport(
      viewport.id,
      viewport.renderingEngineId
    );
    if (!toolGroup) return;

    // check if toolGroup has this tool
    if (!toolGroup.hasTool(planarContourToolName)) {
      toolGroup.addTool(planarContourToolName);
      toolGroup.setToolPassive(planarContourToolName);
    }
  }
}

/**
 * It triggers segmentation render for the given viewportIds
 */
function triggerSegmentationRender(viewport?: string | Types.IViewport): void {
  segmentationRenderingEngine.renderSegmentationsForViewport(viewport);
}

/**
 * It triggers segmentation render for the given segmentationId
 */
function triggerSegmentationRenderBySegmentationId(
  segmentationId?: string
): void {
  segmentationRenderingEngine.renderSegmentation(segmentationId);
}

// Trailing delay before re-rendering a projection-heavy viewport after a
// segmentation-data modification (brush edits fire many events per second).
const DEFERRED_SEGMENTATION_RENDER_DELAY_MS = 240;
const deferredSegmentationRenderTimers = new WeakMap<
  Types.IViewport,
  ReturnType<typeof setTimeout>
>();

/**
 * Whether re-rendering this viewport's segmentations means re-marching a slab
 * per fragment (labelmap over MIP style projections), which is too expensive
 * to repeat for every segmentation-data-modified event.
 */
function isProjectionHeavySegmentationViewport(
  viewport: Types.IViewport
): boolean {
  // Planar viewports are projection-heavy when any of their display
  // sets renders across a slab (e.g. a MIP source with a projected labelmap
  // overlay, which inherits the source's slab thickness).
  const planarViewport = viewport as Partial<{
    getActors: () => Types.ActorEntry[];
    getSourceDisplaySetId: () => string | undefined;
    getDisplaySetAppearance: (
      displaySetId: string
    ) => { slabThickness?: number } | undefined;
  }>;

  if (typeof planarViewport.getDisplaySetAppearance !== 'function') {
    return false;
  }

  const displaySetIds: string[] = [];
  const sourceDisplaySetId = planarViewport.getSourceDisplaySetId?.();

  if (sourceDisplaySetId) {
    displaySetIds.push(sourceDisplaySetId);
  }

  planarViewport.getActors?.().forEach((actorEntry) => {
    if (actorEntry.representationUID) {
      displaySetIds.push(String(actorEntry.representationUID));
    }
  });

  return displaySetIds.some(
    (displaySetId) =>
      (planarViewport.getDisplaySetAppearance(displaySetId)?.slabThickness ??
        0) > 0
  );
}

/**
 * Segmentation render trigger for high-frequency data modifications (brush
 * strokes and the like): viewports that are cheap to repaint render live,
 * while projection-heavy viewports (labelmap over MIP) are re-rendered once
 * the modification stream goes quiet.
 */
function triggerSegmentationRenderForModified(segmentationId?: string): void {
  const viewports =
    segmentationRenderingEngine._getViewportsForSegmentation(segmentationId);
  viewports.forEach((viewport) => {
    const surface = mountOf(viewport)?.current.some(
      (item) =>
        item.type === SegmentationRepresentations.Surface &&
        (!segmentationId || item.segmentationId === segmentationId)
    );
    if (!surface && !isProjectionHeavySegmentationViewport(viewport)) {
      segmentationRenderingEngine.renderSegmentationsForViewport(viewport);
      return;
    }

    const existingTimer = deferredSegmentationRenderTimers.get(viewport);

    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
    }

    deferredSegmentationRenderTimers.set(
      viewport,
      setTimeout(() => {
        deferredSegmentationRenderTimers.delete(viewport);
        segmentationRenderingEngine.renderSegmentationsForViewport(viewport);
      }, DEFERRED_SEGMENTATION_RENDER_DELAY_MS)
    );
  });
}

const segmentationRenderingEngine = new SegmentationRenderingEngine();
export {
  triggerSegmentationRender,
  triggerSegmentationRenderBySegmentationId,
  triggerSegmentationRenderForModified,
  segmentationRenderingEngine,
};
