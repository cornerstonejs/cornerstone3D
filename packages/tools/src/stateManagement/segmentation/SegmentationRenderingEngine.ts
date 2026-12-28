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
import { segmentationEntry } from '../records';
import { invalidateLabelmapCuts } from './helpers/labelmapCutRevision';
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

type SegmentationDetail = Pick<
  SegmentationRepresentation,
  'segmentationId' | 'type'
> & {
  /** A conversion runs, so what the viewport shows is not the result yet. */
  isPending?: boolean;
};

/** The mount of a segmentation that runs on a viewport. `again` tells that the
 * viewport asked for it meanwhile. */
type Turn = {
  type: SegmentationRepresentation['type'];
  again: boolean;
  ended?: Promise<unknown>;
};

/**
 * SegmentationRenderingEngine is a class that is responsible for rendering
 * segmentations. It will render the segmentation based on the segmentation data
 * and their configurations. Note: This is a Singleton class and should not be
 * instantiated directly. To trigger a render for all the segmentations, you can use:
 *
 */
class SegmentationRenderingEngine {
  // A full render (undefined) takes precedence over a set of live drafts.
  private _needsRender = new Map<
    string | Types.IViewport,
    Set<string> | undefined
  >();
  /** The turns of each viewport by segmentation and representation. */
  private _turns = new WeakMap<Types.IViewport, Map<string, Turn>>();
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

  /** A draft invalidated the affected cuts already. Keep any full redraw
   * that was queued for the same frame. */
  renderDraft(viewport: Types.IViewport, segmentationId: string) {
    if (!this._needsRender.has(viewport))
      this._needsRender.set(viewport, new Set());
    this._needsRender.get(viewport)?.add(segmentationId);
    this._render();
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
   * Flags the viewports for the next animation frame, and lets their next draw
   * cut the labelmaps again, as the voxels can be what changed. All requests
   * for one viewport share one entry until `_renderFlaggedSegmentations`
   * takes and clears the queue. A request made while a frame renders then
   * goes into the queue for the next frame.
   */
  private _setViewportsToBeRenderedNextFrame(
    viewportIds: Array<string | Types.IViewport>
  ) {
    viewportIds.forEach((viewportId) => {
      this._needsRender.set(viewportId, undefined);
      const viewport =
        typeof viewportId === 'string'
          ? getEnabledElementByViewportId(viewportId)?.viewport
          : viewportId;
      if (viewport) invalidateLabelmapCuts(viewport);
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

    viewportIds.forEach(([viewportId, drafts]) => {
      // A viewport that throws must not skip the other viewports of the frame,
      // because the set is already cleared and they would not render again.
      try {
        if (
          drafts &&
          typeof viewportId !== 'string' &&
          this._drawDrafts(viewportId, drafts)
        )
          return;
        this._triggerRender(viewportId);
      } catch (error) {
        cs3dLogger.error(error);
      }
    });
  };

  /** The slice actors already cut the new pixels just before the picture
   * draws. Avoid mounting and styling all representations on every move.
   * A pending mount, representation change or full render still reconciles. */
  private _drawDrafts(viewport: Types.IViewport, drafts: Set<string>) {
    if (viewport.isDestroyed || this._turns.get(viewport)?.size !== 0)
      return false;
    const ready = mountOf(viewport)?.current.filter(
      (item) =>
        item.type === SegmentationRepresentations.Labelmap &&
        drafts.has(item.segmentationId)
    );
    if (ready?.length !== drafts.size) return false;
    this._drawAndAnnounce(viewport, ready);
    return true;
  }

  /**
   * Renders the segmentations of a viewport at once, and not in the next
   * animation frame.
   *
   * @returns A promise that resolves when its labelmaps are mounted. Another
   * representation, such as a surface that is computed, can still be on its way.
   */
  public async renderNow(viewport: Types.IViewport): Promise<void> {
    // A mount that runs already can be one of actors that are gone by now.
    const running = [...(this._turns.get(viewport)?.values() ?? [])].filter(
      ({ type }) => type === SegmentationRepresentations.Labelmap
    );
    await Promise.allSettled(running.map(({ ended }) => ended));
    this._needsRender.delete(viewport);
    invalidateLabelmapCuts(viewport);
    try {
      await Promise.all(
        this._triggerRender(viewport)
          .filter(({ type }) => type === SegmentationRepresentations.Labelmap)
          .map(({ mounting }) => mounting)
      );
    } catch (error) {
      cs3dLogger.error(error);
    }
  }

  /** @returns the mounts that it started */
  _triggerRender(
    target: string | Types.IViewport
  ): Array<{ type: string; mounting: Promise<unknown> }> {
    const viewport =
      typeof target === 'string'
        ? getEnabledElementByViewportId(target)?.viewport
        : target;
    if (!viewport || viewport.isDestroyed) return [];
    const mount = mountOf(viewport);
    mount?.reconcile();
    const segmentationRepresentations =
      getSegmentationRepresentations(viewport);
    if (!segmentationRepresentations?.length) return [];

    const isGone = () => viewport.isDestroyed || mount !== mountOf(viewport);
    // One render of the viewport shows every segmentation that is ready. One
    // that takes longer, such as a conversion to surfaces, holds up no other.
    let ready: SegmentationDetail[] = [];
    let waiting = 0;
    let isFlushRequested = false;
    const flush = () => {
      isFlushRequested = false;
      const details = ready;
      ready = [];
      if (details.length && !isGone()) this._drawAndAnnounce(viewport, details);
    };
    const settle = (detail?: SegmentationDetail) => {
      waiting--;
      if (detail) ready.push(detail);
      if (!waiting) flush();
      else if (ready.length && !isFlushRequested) {
        isFlushRequested = true;
        setTimeout(flush, 0);
      }
    };

    const started = segmentationRepresentations
      .map((representation) => ({
        type: representation.type,
        mounting: this._mount(viewport, mount, representation),
      }))
      .filter(({ mounting }) => mounting);
    waiting = started.length;

    return started.map(({ type, mounting }) => ({
      type,
      mounting: mounting.then(settle, (error) => {
        cs3dLogger.error(error);
        settle();
      }),
    }));
  }

  /**
   * Mounts one segmentation on a viewport, once at a time: a request during the
   * mount runs after it. Each segmentation and representation has its own turn.
   *
   * @returns undefined when it is mounting already. The promise gives what there
   * is to render, if anything.
   */
  private _mount(
    viewport: Types.IViewport,
    mount: ReturnType<typeof mountOf>,
    representation: SegmentationRepresentation
  ): Promise<SegmentationDetail | undefined> | undefined {
    const { segmentationId, type } = representation;
    const owner = segmentationEntry(segmentationId);
    const key = `${type}:${segmentationId}`;
    const turns = this._turns.get(viewport) ?? new Map<string, Turn>();
    this._turns.set(viewport, turns);
    const running = turns.get(key);
    if (running) {
      running.again = true;
      return;
    }
    const turn: Turn = { type, again: false };
    turns.set(key, turn);
    const isGone = () => viewport.isDestroyed || mount !== mountOf(viewport);
    const isWanted = () =>
      owner === segmentationEntry(segmentationId) &&
      !!getSegmentation(segmentationId) &&
      (!mount ||
        mount.current.some(
          (item) => item.segmentationId === segmentationId && item.type === type
        ));

    const run = async () => {
      const display = getSegmentationRepresentationDisplay(type);
      const segmentation = getSegmentation(segmentationId);
      if (!segmentation || !display) return;
      if (type === SegmentationRepresentations.Contour)
        this._addPlanarFreeHandToolIfAbsent(viewport);
      const exists = !!segmentation.representationData[type];
      const result = await display.render(viewport, representation);
      if (isGone()) return;
      if (!isWanted()) {
        // It was hidden, unloaded or shown in another way during the mount.
        display.removeRepresentation(viewport, segmentationId, true);
        turn.again = true;
        return;
      }
      if (!exists)
        addDefaultSegmentationListener(viewport, segmentationId, type);
      return { segmentationId, type, isPending: result === 'pending' };
    };

    const mounting = run().finally(() => {
      turns.delete(key);
      if (turn.again && !isGone())
        this.renderSegmentationsForViewport(viewport);
    });
    turn.ended = mounting;
    return mounting;
  }

  /** Renders the viewport, and tells that the segmentations are on screen. */
  private _drawAndAnnounce(
    viewport: Types.IViewport,
    segmentationDetails: SegmentationDetail[]
  ) {
    const mount = mountOf(viewport);
    function onSegmentationRender(evt: Types.EventTypes.ImageRenderedEvent) {
      const { element, viewportId } = evt.detail;

      element.removeEventListener(
        Enums.Events.IMAGE_RENDERED,
        onSegmentationRender as EventListener
      );

      function announce(details: SegmentationDetail[]) {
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
      const finished = segmentationDetails.filter((item) => !item.isPending);
      const isContour = (detail: SegmentationDetail) =>
        detail.type === SegmentationRepresentations.Contour;
      announce(finished.filter((detail) => !isContour(detail)));
      // The annotation render that this image render requests draws the
      // contours. Their event waits for it, so they are on screen then.
      const contours = finished.filter(isContour);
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
function triggerSegmentationRenderForModified(
  segmentationId?: string,
  draftCuts?: ReadonlyMap<Types.IViewport, 'draw' | 'skip'>
): void {
  const viewports =
    segmentationRenderingEngine._getViewportsForSegmentation(segmentationId);
  viewports.forEach((viewport) => {
    const surface = mountOf(viewport)?.current.some(
      (item) =>
        item.type === SegmentationRepresentations.Surface &&
        (!segmentationId || item.segmentationId === segmentationId)
    );
    if (!surface && !isProjectionHeavySegmentationViewport(viewport)) {
      const draft = draftCuts?.get(viewport);
      if (draft === undefined)
        segmentationRenderingEngine.renderSegmentationsForViewport(viewport);
      else if (draft === 'draw')
        segmentationRenderingEngine.renderDraft(viewport, segmentationId);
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
