import isWebGLContextLost from './helpers/isWebGLContextLost';
import BaseRenderingEngine, { VIEWPORT_MIN_SIZE } from './BaseRenderingEngine';
import Events from '../enums/Events';
import eventTarget from '../eventTarget';
import triggerEvent from '../utilities/triggerEvent';
import { coreLog } from '../utilities/logger';
import { clearFailedDraw } from '../init';
import viewportTypeUsesCustomRenderingPipeline, {
  renderCustomPipelineViewport,
} from './helpers/viewportTypeUsesCustomRenderingPipeline';
import getOrCreateCanvas from './helpers/getOrCreateCanvas';
import type EngineViewport from './EngineViewport';
import { vtkOffscreenMultiRenderWindow } from './vtkClasses';
import { attachWebGLContextEvents } from './helpers/attachWebGLContextEvents';
import { setElementTouchActionNone } from './helpers/elementTouchAction';

import type * as EventTypes from '../types/EventTypes';
import type {
  ViewportInput,
  InternalViewportInput,
  NormalizedViewportInput,
} from '../types/IViewport';
import type { VtkOffscreenMultiRenderWindow } from '../types';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import { getViewportClassForInput } from './helpers/viewportTypeToViewportClass';
import { isCanvasContextLost } from './helpers/canvasRecovery';
import copyWebGLCanvasToCanvas from './helpers/copyWebGLCanvasToCanvas';
import getDevicePixelSize from './helpers/getDevicePixelSize';

/**
 * Gives a canvas the size of its element in device pixels, rounded to whole
 * pixels. The tiled engine sizes a canvas by this one rule when it enables a
 * viewport, when it sets its viewports and when it resizes, so the first
 * frame of a viewport is drawn at the size that a resize keeps. A hidden
 * element gives a canvas of no size.
 *
 * It measures the box that holds the canvas, as the context pool engine does:
 * a planar viewport hides this canvas while it draws on the CPU, and a hidden
 * canvas has no size of its own.
 */
function sizeCanvasToElement(canvas: HTMLCanvasElement): void {
  const { width, height } = getDevicePixelSize(canvas.parentElement ?? canvas);

  canvas.width = width;
  canvas.height = height;
}

/**
 * The offscreen window, which also takes in the renderer that a viewport
 * had before it drew through WebGL (`adoptRenderer`).
 */
type RenderWindowThatAdopts = VtkOffscreenMultiRenderWindow & {
  adoptRenderer: (id: string, renderer: vtkRenderer) => void;
};

interface ViewportDisplayCoords {
  sxStartDisplayCoords: number;
  syStartDisplayCoords: number;
  sxEndDisplayCoords: number;
  syEndDisplayCoords: number;
  sx: number;
  sy: number;
  sWidth: number;
  sHeight: number;
}

/**
 * A RenderingEngine takes care of the full pipeline of creating viewports and rendering
 * them on a large offscreen canvas and transmitting this data back to the screen. This allows us
 * to leverage the power of vtk.js whilst only using one WebGL context for the processing, and allowing
 * us to share texture memory across on-screen viewports that show the same data.
 *
 *
 * Instantiating a rendering engine:
 * ```js
 * const renderingEngine = new RenderingEngine('pet-ct-rendering-engine');
 * ```
 *
 * There are various ways you can trigger a render on viewports. The simplest is to call `render()`
 * on the rendering engine; however, it will trigger a render on all viewports. A more efficient
 * way to do this is to call `renderViewports([viewportId])` on the rendering engine to
 * trigger a render on a specific viewport(s). Each viewport also has a `.render` method which can be used to trigger a render on that
 * viewport.
 *
 *
 * RenderingEngine checks for WebGL context availability to determine if GPU rendering is possible.
 * If a WebGL context is not available, RenderingEngine will fall back to CPU rendering for planar viewports.
 * However, for volume rendering, GPU availability is required, and an error will be thrown if attempted without GPU support.
 *
 * By default, RenderingEngine will use the vtk.js-enabled pipeline for rendering viewports.
 * However, if a custom rendering pipeline is specified by a custom viewport, it will be used instead.
 * A planar viewport that draws on the CPU uses this custom pipeline.
 *
 * @public
 */
const log = coreLog.getLogger('RenderingEngine', 'TiledRenderingEngine');

class TiledRenderingEngine extends BaseRenderingEngine {
  private _skippedByLostContext = new Set<string>();
  private detachWebGLContextEvents?: () => void;

  constructor(id?: string) {
    super(id);

    if (!this.useCPURendering) {
      this.ensureOffscreenResources();
    }
  }

  private ensureOffscreenResources(): void {
    if (!this.offscreenMultiRenderWindow) {
      this.offscreenMultiRenderWindow =
        vtkOffscreenMultiRenderWindow.newInstance();
      this.offScreenCanvasContainer = Object.assign(
        document.createElement('div'),
        { width: 0, height: 0 }
      );
      this.offscreenMultiRenderWindow.setContainer(
        this.offScreenCanvasContainer
      );
      this.detachWebGLContextEvents = attachWebGLContextEvents(
        this.offscreenMultiRenderWindow,
        this.id,
        0,
        () => this._renderViewportsOfRestoredContext()
      );
    }
  }

  /**
   * The viewports that vtk.js draws in the offscreen window: those of the
   * vtk.js pipeline, except the viewports that wait for WebGL.
   */
  private _getViewportsDrawnInWindow(): EngineViewport[] {
    return this._getViewportsAsArray().filter(
      (vp) =>
        viewportTypeUsesCustomRenderingPipeline(vp.type) === false &&
        !this._renderersWaitingForWebGL.has(vp.id)
    );
  }

  /**
   * Gives a viewport that waited for WebGL its part of the offscreen canvas,
   * as a viewport that the GPU draws gets it at its mount, with the renderer
   * that it has had since its mount. The engine makes its window now when
   * it has none; the first render of the window makes the WebGL context.
   */
  protected _attachViewportWaitingForWebGL(viewport: EngineViewport): void {
    const renderer = this._renderersWaitingForWebGL.get(viewport.id);

    if (!renderer) {
      return;
    }

    this._renderersWaitingForWebGL.delete(viewport.id);
    this.ensureOffscreenResources();

    const viewports = this._getViewportsDrawnInWindow();
    // The window renders when it fits its canvas, before the renderer joins,
    // as at a mount.
    const { offScreenCanvasWidth, offScreenCanvasHeight } =
      this._resizeOffScreenCanvas(
        viewports.map((vp) => getOrCreateCanvas(vp.element))
      );

    (this.offscreenMultiRenderWindow as RenderWindowThatAdopts).adoptRenderer(
      viewport.id,
      renderer
    );
    this._resize(viewports, offScreenCanvasWidth, offScreenCanvasHeight);
  }

  /**
   * The frame of a viewport that waits for WebGL and has nothing for WebGL
   * to draw: what the copy of a frame of its empty renderer gives, its
   * background, with no WebGL context.
   */
  private _renderWithoutWebGL(
    viewport: EngineViewport
  ): EventTypes.ImageRenderedEventDetail {
    const {
      element,
      canvas,
      id: viewportId,
      renderingEngineId,
      suppressEvents,
    } = viewport;

    if (isCanvasContextLost(canvas.getContext('2d'))) {
      this._skippedByLostContext.add(viewportId);
      return;
    }

    this._fillWithBackgroundOfRenderer(viewport);

    return {
      element,
      suppressEvents,
      viewportId,
      renderingEngineId,
      viewportStatus: viewport.viewportStatus,
    };
  }

  /**
   * Renders once more every viewport that vtk.js draws, after the browser
   * restored the WebGL context of the offscreen canvas. The GL objects of that
   * context were dropped before this runs, so the render builds them again
   * from the data in memory. A destroyed engine renders nothing.
   */
  private _renderViewportsOfRestoredContext(): void {
    if (this.hasBeenDestroyed) {
      return;
    }

    const viewportIds = this._getViewportsAsArray()
      .filter(
        (viewport) => !viewportTypeUsesCustomRenderingPipeline(viewport.type)
      )
      .map((viewport) => {
        clearFailedDraw(viewport);
        return viewport.id;
      });

    if (viewportIds.length) {
      this.renderViewports(viewportIds);
    }
  }

  /**
   * Removes the WebGL context listeners of the offscreen canvas, then
   * destroys the engine.
   */
  public destroy(): void {
    this.detachWebGLContextEvents?.();
    this.detachWebGLContextEvents = undefined;
    super.destroy();
  }
  /**
   * Enables a viewport to be driven by the offscreen vtk.js rendering engine.
   *
   * @param viewportInputEntry - Information object used to
   * construct and enable the viewport.
   */
  protected enableVTKjsDrivenViewport(
    viewportInputEntry: NormalizedViewportInput
  ) {
    const canvas = getOrCreateCanvas(viewportInputEntry.element);

    sizeCanvasToElement(canvas);

    // A viewport that waits for WebGL takes no part of the offscreen canvas.
    if (this._waitsForWebGL(viewportInputEntry)) {
      this.addVtkjsDrivenViewport({ ...viewportInputEntry, canvas });
      return;
    }

    this.ensureOffscreenResources();
    const viewportsDrivenByVtkJs = this._getViewportsDrawnInWindow();

    const canvasesDrivenByVtkJs = viewportsDrivenByVtkJs.map((vp) => vp.canvas);

    canvasesDrivenByVtkJs.push(canvas);

    // 2.c Calculating the new size for offScreen Canvas
    const { offScreenCanvasWidth, offScreenCanvasHeight } =
      this._resizeOffScreenCanvas(canvasesDrivenByVtkJs);

    // 2.d Re-position previous viewports on the offScreen Canvas based on the new
    // offScreen canvas size
    const xOffset = this._resize(
      viewportsDrivenByVtkJs as EngineViewport[],
      offScreenCanvasWidth,
      offScreenCanvasHeight
    );

    const internalViewportEntry = { ...viewportInputEntry, canvas };

    // 3 Add the requested viewport to rendering Engine
    this.addVtkjsDrivenViewport(internalViewportEntry, {
      offScreenCanvasWidth,
      offScreenCanvasHeight,
      xOffset,
    });
  }

  /**
   *  Adds a viewport driven by vtk.js to the `RenderingEngine`.
   *
   * A planar viewport mounted while CPU rendering is chosen waits for WebGL:
   * it gets a renderer of its own and no part of the offscreen canvas until
   * it draws through WebGL (`_attachViewportWaitingForWebGL`), so a viewport
   * that draws on the CPU makes no WebGL context. Its callers then pass no
   * `offscreenCanvasProperties`.
   *
   * @param viewportInputEntry - Information object used to construct and enable the viewport.
   * @param options - Options object used to configure the viewport.
   * @param options.offScreenCanvasWidth - The width of the offscreen canvas.
   * @param options.offScreenCanvasHeight - The height of the offscreen canvas.
   * @param options.xOffset - The x offset of the viewport on the offscreen canvas.
   */
  protected addVtkjsDrivenViewport(
    viewportInputEntry: InternalViewportInput,
    offscreenCanvasProperties?: {
      offScreenCanvasWidth: number;
      offScreenCanvasHeight: number;
      xOffset: number;
    }
  ): void {
    const { element, canvas, viewportId, type, defaultOptions } =
      viewportInputEntry;

    // Make the element not focusable, we use this for modifier keys to work
    element.tabIndex = -1;

    // Deliver touch input to cornerstone tools instead of the browser
    // (scroll, pinch-zoom, double-tap zoom). Restored in _resetViewport.
    setElementTouchActionNone(element);

    let place: Pick<ViewportDisplayCoords, 'sx' | 'sy' | 'sWidth' | 'sHeight'>;

    if (this._waitsForWebGL(viewportInputEntry)) {
      this._addRendererWaitingForWebGL(viewportId, defaultOptions.background);
      place = { sx: 0, sy: 0, sWidth: canvas.width, sHeight: canvas.height };
    } else {
      this.ensureOffscreenResources();

      const { offScreenCanvasWidth, offScreenCanvasHeight, xOffset } =
        offscreenCanvasProperties;

      // 1. Calculate the size of location of the viewport on the offScreen canvas
      const {
        sxStartDisplayCoords,
        syStartDisplayCoords,
        sxEndDisplayCoords,
        syEndDisplayCoords,
        sx,
        sy,
        sWidth,
        sHeight,
      } = this._getViewportCoordsOnOffScreenCanvas(
        viewportInputEntry,
        offScreenCanvasWidth,
        offScreenCanvasHeight,
        xOffset
      );
      // 2. Add a renderer to the offScreenMultiRenderWindow
      this.offscreenMultiRenderWindow.addRenderer({
        viewport: [
          sxStartDisplayCoords,
          syStartDisplayCoords,
          sxEndDisplayCoords,
          syEndDisplayCoords,
        ],
        id: viewportId,
        background: defaultOptions.background
          ? defaultOptions.background
          : [0, 0, 0],
      });
      place = { sx, sy, sWidth, sHeight };
    }

    // 3. ViewportInput to be passed to a stack/volume viewport
    const viewportInput = {
      id: viewportId,
      element, // div
      renderingEngineId: this.id,
      type,
      canvas,
      ...place,
      defaultOptions: defaultOptions || {},
    } as ViewportInput;

    // 4. Create a proper viewport based on the type of the viewport
    const ViewportClass = getViewportClassForInput(viewportInputEntry);

    if (!ViewportClass) {
      throw new Error(`Viewport Type ${type} is not supported`);
    }

    const viewport = new ViewportClass(viewportInput) as EngineViewport;

    // 5. Storing the viewports
    this._viewports.set(viewportId, viewport);

    const eventDetail: EventTypes.ElementEnabledEventDetail = {
      element,
      viewportId,
      renderingEngineId: this.id,
    };

    if (!(viewport as { suppressEvents?: boolean }).suppressEvents) {
      triggerEvent(eventTarget, Events.ELEMENT_ENABLED, eventDetail);
    }
  }

  /**
   * Sets multiple vtk.js driven viewports to
   * the `RenderingEngine`.
   *
   * @param viewportInputEntries - An array of information
   * objects used to construct and enable the viewports.
   */
  protected setVtkjsDrivenViewports(
    viewportInputEntries: NormalizedViewportInput[]
  ) {
    // Deal with vtkjs driven viewports
    if (viewportInputEntries.length) {
      // 1. Getting all the canvases from viewports calculation of the new offScreen size
      const vtkDrivenCanvases = viewportInputEntries.map((vp) =>
        getOrCreateCanvas(vp.element)
      );

      // Ensure the canvas size includes any scaling due to device pixel ratio
      vtkDrivenCanvases.forEach(sizeCanvasToElement);

      // A viewport that waits for WebGL takes no part of the offscreen canvas.
      const waits = viewportInputEntries.map((entry) =>
        this._waitsForWebGL(entry)
      );
      const drawnCanvases = vtkDrivenCanvases.filter((_, i) => !waits[i]);

      // 2. Set canvas size based on height and sum of widths
      let offScreenCanvasWidth = 0;
      let offScreenCanvasHeight = 0;

      if (drawnCanvases.length) {
        this.ensureOffscreenResources();
        ({ offScreenCanvasWidth, offScreenCanvasHeight } =
          this._resizeOffScreenCanvas(drawnCanvases));
      }

      /*
          TODO: Commenting this out until we can mock the Canvas usage in the tests (or use jsdom?)
          if (!offScreenCanvasWidth || !offScreenCanvasHeight) {
            throw new Error('Invalid offscreen canvas width or height')
          }*/

      // 3. Adding the viewports based on the viewportInputEntry definition to the
      // rendering engine.
      let xOffset = 0;
      for (let i = 0; i < viewportInputEntries.length; i++) {
        const vtkDrivenViewportInputEntry = viewportInputEntries[i];
        const canvas = vtkDrivenCanvases[i];
        const internalViewportEntry = {
          ...vtkDrivenViewportInputEntry,
          canvas,
        };

        if (waits[i]) {
          this.addVtkjsDrivenViewport(internalViewportEntry);
          continue;
        }

        this.addVtkjsDrivenViewport(internalViewportEntry, {
          offScreenCanvasWidth,
          offScreenCanvasHeight,
          xOffset,
        });

        // Incrementing the xOffset which provides the horizontal location of each
        // viewport on the offScreen canvas
        xOffset += canvas.width;
      }
    }
  }

  /**
   * Resizes viewports that use VTK.js for rendering. With `keepCamera` false
   * each viewport then fits its view to its new size
   * (`resetViewStateForResize`), as the legacy viewports did; with
   * `keepCamera` true it keeps its view.
   */
  protected _resizeVTKViewports(
    vtkDrivenViewports: EngineViewport[],
    keepCamera = true,
    immediate = true
  ) {
    // Ensure all the canvases are ready for rendering
    const canvasesDrivenByVtkJs = vtkDrivenViewports.map(
      (vp: EngineViewport) => {
        return getOrCreateCanvas(vp.element);
      }
    );

    // reset the canvas size to the client size
    canvasesDrivenByVtkJs.forEach(sizeCanvasToElement);

    // A viewport that waits for WebGL takes no part of the offscreen canvas:
    // it keeps the size of its canvas.
    const waits = (vp: EngineViewport) =>
      this._renderersWaitingForWebGL.has(vp.id);
    const drawnViewports = vtkDrivenViewports.filter((vp) => !waits(vp));

    vtkDrivenViewports.filter(waits).forEach((vp) => {
      vp.sx = 0;
      vp.sy = 0;
      vp.sWidth = vp.canvas.width;
      vp.sHeight = vp.canvas.height;
    });

    if (drawnViewports.length) {
      // 1. Recalculate and resize the offscreen canvas size
      const { offScreenCanvasWidth, offScreenCanvasHeight } =
        this._resizeOffScreenCanvas(
          drawnViewports.map((vp) => getOrCreateCanvas(vp.element))
        );

      // 2. Recalculate the viewports location on the off screen canvas
      this._resize(drawnViewports, offScreenCanvasWidth, offScreenCanvasHeight);
    }

    const resize = () =>
      vtkDrivenViewports.forEach((vp) => {
        vp.resize?.();

        if (!keepCamera) {
          vp.resetViewStateForResize?.();
        }
      });

    // 4. If render is immediate: Render all
    if (immediate) {
      this._resizeAndRender(vtkDrivenViewports, resize);
    } else {
      resize();
    }
  }

  /**
   * Renders all viewports.
   */
  protected _renderFlaggedViewports = () => {
    this._throwIfDestroyed();
    this._runBeforeRenderTasks();
    this._deferHeldViewports();

    const withOwnCanvas = this._takeViewportsWithOwnCanvas();

    this._runBeforeDrawTasksOfViewports();

    if (this._needsRender.size === 0) {
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
      this._runAfterRenderTasks(this._drawOnOwnCanvases(withOwnCanvas));
      return;
    }

    const renderStart = performance.now();
    this._skippedByLostContext.clear();
    const eventDetailArray = [];
    const renderedViewports: EngineViewport[] = [];
    try {
      // A flagged viewport that waited for WebGL and now draws through it
      // joins the window first, so the one draw call draws it too.
      this._getViewportsAsArray().forEach((viewport) => {
        if (
          this._needsRender.has(viewport.id) &&
          this._drawsThroughWebGL(viewport)
        ) {
          this._attachViewportWaitingForWebGL(viewport);
        }
      });

      const drawnTogether = this._drawFlaggedRenderers();

      for (const viewport of this._getViewportsAsArray()) {
        if (!this._needsRender.has(viewport.id)) {
          continue;
        }
        this._drawViewportOfFrame(viewport, () => {
          if (!drawnTogether) {
            this.performVtkDrawCall(viewport.id);
          }
          const detail = this.renderViewportUsingCustomOrVtkPipeline(viewport);
          if (this._skippedByLostContext.has(viewport.id)) {
            return;
          }
          if (!this._waitsForStorage(viewport, renderStart)) {
            eventDetailArray.push(detail);
            renderedViewports.push(viewport);
          }
          viewport.setRendered();
        });
      }
    } finally {
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
    }
    this._renderLateRequests();

    eventDetailArray.forEach((eventDetail) => {
      // Very small viewports won't have an element
      if (!eventDetail?.element) {
        return;
      }
      triggerEvent(eventDetail.element, Events.IMAGE_RENDERED, eventDetail);
    });

    this._runAfterRenderTasks([
      ...renderedViewports,
      ...this._drawOnOwnCanvases(withOwnCanvas),
    ]);

    // Fidelity event after IMAGE_RENDERED so consumers can query the frame
    // that was just drawn.
    this._notifyFidelityOfRenderedViewports(renderedViewports);
  };

  /**
   * Draws the renderers of all flagged viewports in one draw call.
   *
   * @returns false when that draw threw. One renderer is enough for that, and
   *   vtk.js does not say which, so the frame then draws each viewport by
   *   itself.
   */
  private _drawFlaggedRenderers(): boolean {
    try {
      if (this.offscreenMultiRenderWindow) {
        this.performVtkDrawCall();
      }

      return true;
    } catch (error) {
      log.debug('The shared draw failed. Each viewport is drawn alone', error);

      return false;
    }
  }

  /**
   * Performs the single `vtk.js` draw call which is used to render the offscreen
   * canvas for vtk.js. This is a bulk rendering step for all Volume and Stack
   * viewports when GPU rendering is available.
   *
   * @param onlyViewportId - Draws this viewport alone
   */
  private performVtkDrawCall(onlyViewportId?: string) {
    // Render all viewports under vtk.js' control.
    const { offscreenMultiRenderWindow } = this;
    if (isWebGLContextLost(offscreenMultiRenderWindow)) {
      return;
    }
    const renderWindow = offscreenMultiRenderWindow.getRenderWindow();

    const renderers = offscreenMultiRenderWindow.getRenderers();

    if (!renderers.length) {
      return;
    }

    for (let i = 0; i < renderers.length; i++) {
      const { renderer, id } = renderers[i];

      // Requesting viewports that need rendering to be rendered only.
      // Also enable overlay renderers linked to a viewport (id = viewportId::suffix).
      const viewportId = id.split('::')[0];
      if (
        onlyViewportId === undefined
          ? this._needsRender.has(viewportId)
          : viewportId === onlyViewportId
      ) {
        renderer.setDraw(true);
      } else {
        renderer.setDraw(false);
      }
    }

    try {
      renderWindow.render();
    } catch (error) {
      if (!isWebGLContextLost(offscreenMultiRenderWindow)) {
        throw error;
      }
      log.warn('WebGL context lost during draw', error);
    } finally {
      renderers.forEach(({ renderer }) => renderer.setDraw(false));
    }
  }

  /**
   * Renders the given viewport
   * using its proffered method.
   *
   * @param viewport - The viewport to render
   */
  protected renderViewportUsingCustomOrVtkPipeline(
    viewport: EngineViewport
  ): EventTypes.ImageRenderedEventDetail {
    let eventDetail: EventTypes.ImageRenderedEventDetail;

    // Rendering engines start having issues without at least two pixels
    // in each direction
    if (
      viewport.sWidth < VIEWPORT_MIN_SIZE ||
      viewport.sHeight < VIEWPORT_MIN_SIZE
    ) {
      log.warn('Viewport is too small', viewport.sWidth, viewport.sHeight);
      return;
    }
    if (viewportTypeUsesCustomRenderingPipeline(viewport.type) === true) {
      eventDetail = renderCustomPipelineViewport(viewport);
    } else if (this._renderersWaitingForWebGL?.has(viewport.id)) {
      eventDetail = this._renderWithoutWebGL(viewport);
    } else {
      if (!this.offscreenMultiRenderWindow) {
        throw new Error(
          'GPU not available, and using a viewport with no custom render pipeline.'
        );
      }

      const { offscreenMultiRenderWindow } = this;
      const openGLRenderWindow =
        offscreenMultiRenderWindow.getOpenGLRenderWindow();
      const context = !isWebGLContextLost(offscreenMultiRenderWindow)
        ? openGLRenderWindow.get3DContext()
        : null;
      if (!context) {
        this._skippedByLostContext.add(viewport.id);
        return;
      }
      const offScreenCanvas = context.canvas;

      eventDetail = this._renderViewportFromVtkCanvasToOnscreenCanvas(
        viewport,
        offScreenCanvas
      );
    }

    return eventDetail;
  }

  /**
   * Renders a particular `Viewport`'s on screen canvas.
   * @param viewport - The `Viewport` to render.
   * @param offScreenCanvas - The offscreen canvas to render from.
   */
  protected _renderViewportFromVtkCanvasToOnscreenCanvas(
    viewport: EngineViewport,
    offScreenCanvas: HTMLCanvasElement
  ): EventTypes.ImageRenderedEventDetail {
    const {
      element,
      canvas,
      sx,
      sy,
      sWidth,
      sHeight,
      id: viewportId,
      renderingEngineId,
      suppressEvents,
    } = viewport;

    const { width: dWidth, height: dHeight } = canvas;

    const onScreenContext = canvas.getContext('2d');
    if (isCanvasContextLost(onScreenContext)) {
      this._skippedByLostContext.add(viewportId);
      return;
    }

    copyWebGLCanvasToCanvas(
      onScreenContext,
      offScreenCanvas,
      sx,
      sy,
      sWidth,
      sHeight,
      0, //dx
      0, // dy
      dWidth,
      dHeight
    );

    return {
      element,
      suppressEvents,
      viewportId,
      renderingEngineId,
      viewportStatus: viewport.viewportStatus,
    };
  }

  /**
   * Resizes the offscreen canvas based on the provided vtk.js driven canvases.
   *
   * @param canvases - An array of HTML Canvas
   */
  private _resizeOffScreenCanvas(canvasesDrivenByVtkJs: HTMLCanvasElement[]): {
    offScreenCanvasWidth: number;
    offScreenCanvasHeight: number;
  } {
    const { offScreenCanvasContainer, offscreenMultiRenderWindow } = this;

    // 1. Calculated the height of the offScreen canvas to be the maximum height
    // between canvases
    const offScreenCanvasHeight = Math.max(
      ...canvasesDrivenByVtkJs.map((canvas) => canvas.height)
    );

    // 2. Calculating the width of the offScreen canvas to be the sum of all
    let offScreenCanvasWidth = 0;

    canvasesDrivenByVtkJs.forEach((canvas) => {
      offScreenCanvasWidth += canvas.width;
    });

    offScreenCanvasContainer.width = offScreenCanvasWidth;
    offScreenCanvasContainer.height = offScreenCanvasHeight;

    // 3. Resize command
    offscreenMultiRenderWindow.resize();

    return { offScreenCanvasWidth, offScreenCanvasHeight };
  }

  /**
   * Recalculates and updates the viewports location on the offScreen canvas upon its resize
   *
   * @param viewports - An array of viewports
   * @param offScreenCanvasWidth - new offScreen canvas width
   * @param offScreenCanvasHeight - new offScreen canvas height
   *
   * @returns _xOffset the final offset which will be used for the next viewport
   */
  private _resize(
    viewportsDrivenByVtkJs: EngineViewport[],
    offScreenCanvasWidth: number,
    offScreenCanvasHeight: number
  ): number {
    // Redefine viewport properties
    let _xOffset = 0;

    for (let i = 0; i < viewportsDrivenByVtkJs.length; i++) {
      const viewport = viewportsDrivenByVtkJs[i];
      const {
        sxStartDisplayCoords,
        syStartDisplayCoords,
        sxEndDisplayCoords,
        syEndDisplayCoords,
        sx,
        sy,
        sWidth,
        sHeight,
      } = this._getViewportCoordsOnOffScreenCanvas(
        viewport as EngineViewport,
        offScreenCanvasWidth,
        offScreenCanvasHeight,
        _xOffset
      );

      _xOffset += viewport.canvas.width;

      viewport.sx = sx;
      viewport.sy = sy;
      viewport.sWidth = sWidth;
      viewport.sHeight = sHeight;

      // Updating the renderer for the viewport
      const renderer = this.offscreenMultiRenderWindow.getRenderer(viewport.id);
      renderer.setViewport(
        sxStartDisplayCoords,
        syStartDisplayCoords,
        sxEndDisplayCoords,
        syEndDisplayCoords
      );
    }

    // Returns the final xOffset
    return _xOffset;
  }

  /**
   * Calculates the location of the provided viewport on the offScreenCanvas
   *
   * @param viewports - An array of viewports
   * @param offScreenCanvasWidth - new offScreen canvas width
   * @param offScreenCanvasHeight - new offScreen canvas height
   * @param _xOffset - xOffSet to draw
   */
  private _getViewportCoordsOnOffScreenCanvas(
    viewport: InternalViewportInput | EngineViewport,
    offScreenCanvasWidth: number,
    offScreenCanvasHeight: number,
    _xOffset: number
  ): ViewportDisplayCoords {
    const { canvas } = viewport;
    const { width: sWidth, height: sHeight } = canvas;

    // Update the canvas drawImage offsets.
    const sx = _xOffset;
    const sy = 0;

    const sxStartDisplayCoords = sx / offScreenCanvasWidth;

    // Need to offset y if it not max height
    const syStartDisplayCoords =
      sy + (offScreenCanvasHeight - sHeight) / offScreenCanvasHeight;

    const sWidthDisplayCoords = sWidth / offScreenCanvasWidth;
    const sHeightDisplayCoords = sHeight / offScreenCanvasHeight;

    return {
      sxStartDisplayCoords,
      syStartDisplayCoords,
      sxEndDisplayCoords: sxStartDisplayCoords + sWidthDisplayCoords,
      syEndDisplayCoords: syStartDisplayCoords + sHeightDisplayCoords,
      sx,
      sy,
      sWidth,
      sHeight,
    };
  }
}

export default TiledRenderingEngine;
