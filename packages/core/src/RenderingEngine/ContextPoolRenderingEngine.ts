import BaseRenderingEngine, { VIEWPORT_MIN_SIZE } from './BaseRenderingEngine';
import WebGLContextPool from './WebGLContextPool';
import { clearFailedDraw, getConfiguration } from '../init';
import Events from '../enums/Events';
import eventTarget from '../eventTarget';
import triggerEvent from '../utilities/triggerEvent';
import { coreLog } from '../utilities/logger';
import viewportTypeUsesCustomRenderingPipeline, {
  renderCustomPipelineViewport,
  viewportUsesCustomRenderingPipeline,
} from './helpers/viewportTypeUsesCustomRenderingPipeline';
import getOrCreateCanvas, {
  updateCanvasSizeAndAspectRatio,
} from './helpers/getOrCreateCanvas';
import { setElementTouchActionNone } from './helpers/elementTouchAction';
import isWebGLContextLost from './helpers/isWebGLContextLost';
import {
  getVolume3DInteractivePresentSize,
  isVolume3DFrameTimed,
  peekVolume3DInteractivePresentSize,
  recordVolume3DPresent,
} from './helpers/volume3DTargetFps';
import { placeMarker } from './helpers/orientationMarkerPlace';

import type * as EventTypes from '../types/EventTypes';
import type {
  ViewportInput,
  InternalViewportInput,
  NormalizedViewportInput,
} from '../types/IViewport';
import type EngineViewport from './EngineViewport';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type {
  OffscreenCanvasContainer,
  VtkOffscreenMultiRenderWindow,
} from '../types';
import { getViewportClassForInput } from './helpers/viewportTypeToViewportClass';
import { isCanvasContextLost } from './helpers/canvasRecovery';
import copyWebGLCanvasToCanvas from './helpers/copyWebGLCanvasToCanvas';
import getDevicePixelSize from './helpers/getDevicePixelSize';

/**
 * ContextPoolRenderingEngine extends BaseRenderingEngine to provide parallel rendering
 * capabilities using multiple WebGL contexts for improved performance.
 *
 * @public
 */
const log = coreLog.getLogger('RenderingEngine', 'ContextPoolRenderingEngine');

const syncPixel = new Uint8Array(4);

/**
 * The offscreen window, which also takes in the renderer that a viewport
 * had before it drew through WebGL (`adoptRenderer`).
 */
type RenderWindowThatAdopts = VtkOffscreenMultiRenderWindow & {
  adoptRenderer: (id: string, renderer: vtkRenderer) => void;
};

/**
 * Block until the GPU has run the commands of this context. A 1×1 read of the
 * default framebuffer is a sync point in every browser; `gl.finish()` is not,
 * and a drawImage into a GPU-accelerated 2D canvas does not wait either.
 */
function waitForGpu(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  if (
    typeof WebGL2RenderingContext !== 'undefined' &&
    gl instanceof WebGL2RenderingContext
  ) {
    // A bound pack buffer turns the read into an error that does not sync.
    const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPixel);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    return;
  }
  const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPixel);
  gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
}

class ContextPoolRenderingEngine extends BaseRenderingEngine {
  private _skippedByLostContext = new Set<string>();

  private contextPool?: WebGLContextPool;

  constructor(id?: string) {
    super(id);
    if (!this.useCPURendering) {
      this.ensureContextPool();
    }
  }

  private ensureContextPool(): WebGLContextPool {
    if (!this.contextPool) {
      const { rendering } = getConfiguration();
      const { webGlContextCount } = rendering;
      this.contextPool = new WebGLContextPool(
        webGlContextCount,
        this.id,
        (contextIndex) => this._renderViewportsOfRestoredContext(contextIndex)
      );
    }

    return this.contextPool;
  }

  /**
   * Gives a viewport that waited for WebGL the first context of the pool, as
   * a viewport that the GPU draws gets it at its mount, with the renderer
   * that it has had since its mount. The engine makes the pool now when it
   * has none; the first render of its window makes the WebGL context.
   */
  protected _attachViewportWaitingForWebGL(viewport: EngineViewport): void {
    const renderer = this._renderersWaitingForWebGL.get(viewport.id);

    if (!renderer) {
      return;
    }

    this._renderersWaitingForWebGL.delete(viewport.id);

    const contextPool = this.ensureContextPool();
    const contextIndex = 0;

    contextPool.assignViewportToContext(viewport.id, contextIndex);
    contextPool.updateViewportSize(
      viewport.id,
      viewport.sWidth,
      viewport.sHeight
    );

    const { context, container } = contextPool.getContextByIndex(contextIndex);

    // The window renders when it fits its canvas, before the renderer joins,
    // as at a mount.
    this._fitOffScreenCanvasToContext(contextIndex, container, context);
    (context as RenderWindowThatAdopts).adoptRenderer(viewport.id, renderer);
  }

  /**
   * Renders once more every viewport that draws through a context that the
   * browser restored. The GL objects of that context were dropped before this
   * runs, so the render builds them again from the data in memory. A
   * destroyed engine renders nothing.
   */
  private _renderViewportsOfRestoredContext(contextIndex: number): void {
    if (this.hasBeenDestroyed || !this.contextPool) {
      return;
    }

    const viewportIds = this._getViewportsAsArray()
      .filter(
        (viewport) =>
          !viewportUsesCustomRenderingPipeline(viewport) &&
          this.contextPool.getContextIndexForViewport(viewport.id) ===
            contextIndex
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
   * Whether the WebGL context that a viewport draws through is lost now. The
   * engine then leaves the viewport flagged and its canvas as it is, and the
   * restore of the context renders it again.
   */
  protected _isViewportContextLost(viewport: EngineViewport): boolean {
    if (!this.contextPool || viewportUsesCustomRenderingPipeline(viewport)) {
      return false;
    }

    const contextIndex = this.contextPool.getContextIndexForViewport(
      viewport.id
    );

    return isWebGLContextLost(
      this.contextPool.getContextByIndex(contextIndex)?.context
    );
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
    const viewports = this._getViewportsAsArray();
    const viewportsDrivenByVtkJs = viewports.filter(
      (vp) => viewportTypeUsesCustomRenderingPipeline(vp.type) === false
    );

    const canvasesDrivenByVtkJs = viewportsDrivenByVtkJs.map((vp) => vp.canvas);

    const canvas = getOrCreateCanvas(viewportInputEntry.element);
    updateCanvasSizeAndAspectRatio(canvas);
    canvasesDrivenByVtkJs.push(canvas);

    const internalViewportEntry = { ...viewportInputEntry, canvas };

    this.addVtkjsDrivenViewport(internalViewportEntry);
  }

  /**
   *  Adds a viewport driven by vtk.js to the `RenderingEngine`.
   *
   * Every such viewport draws through the first WebGL context of the pool.
   * The legacy stack viewport was spread over the contexts, because it never
   * showed a volume. A planar viewport can show a volume at any time after
   * its mount, also when it shows a stack at first, and the texture of a
   * volume is shared by every viewport that shows it. A texture that two
   * contexts draw is deleted and uploaded again at every switch between
   * them.
   *
   * A planar viewport mounted while CPU rendering is chosen waits for WebGL:
   * it gets its context when it first draws through WebGL
   * (`_attachViewportWaitingForWebGL`), so a viewport that draws on the CPU
   * makes no context and no pool.
   *
   * @param viewportInputEntry - Information object used to construct and enable the viewport.
   */
  protected addVtkjsDrivenViewport(
    viewportInputEntry: InternalViewportInput
  ): void {
    const { element, canvas, viewportId, type, defaultOptions } =
      viewportInputEntry;

    element.tabIndex = -1;

    // Deliver touch input to cornerstone tools instead of the browser
    // (scroll, pinch-zoom, double-tap zoom). Restored in _resetViewport.
    setElementTouchActionNone(element);

    if (this._waitsForWebGL(viewportInputEntry)) {
      this._addRendererWaitingForWebGL(viewportId, defaultOptions.background);
    } else {
      const contextPool = this.ensureContextPool();
      const contextIndex = 0;
      contextPool.assignViewportToContext(viewportId, contextIndex);

      // Track viewport size
      contextPool.updateViewportSize(viewportId, canvas.width, canvas.height);

      // Get the context and add the renderer
      const contextData = contextPool.getContextByIndex(contextIndex);

      const { context: offscreenMultiRenderWindow, container } = contextData;

      // Initialize the offscreen canvas size to the max size for this context
      const maxSize = contextPool.getMaxSizeForContext(contextIndex);
      container.width = maxSize.width;
      container.height = maxSize.height;

      offscreenMultiRenderWindow.resize();

      offscreenMultiRenderWindow.addRenderer({
        viewport: [0, 0, 1, 1],
        id: viewportId,
        background: defaultOptions.background
          ? defaultOptions.background
          : [0, 0, 0],
      });
    }

    const viewportInput = {
      id: viewportId,
      element,
      renderingEngineId: this.id,
      type,
      canvas,
      sx: 0,
      sy: 0,
      sWidth: canvas.width,
      sHeight: canvas.height,
      defaultOptions: defaultOptions || {},
    } as ViewportInput;

    const ViewportClass = getViewportClassForInput(viewportInputEntry);

    if (!ViewportClass) {
      throw new Error(`Viewport Type ${type} is not supported`);
    }

    const viewport = new ViewportClass(viewportInput);

    this._viewports.set(viewportId, viewport as EngineViewport);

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
    if (viewportInputEntries.length) {
      const vtkDrivenCanvases = viewportInputEntries.map((vp) =>
        getOrCreateCanvas(vp.element)
      );

      vtkDrivenCanvases.forEach((canvas) =>
        updateCanvasSizeAndAspectRatio(canvas)
      );

      for (let i = 0; i < viewportInputEntries.length; i++) {
        const vtkDrivenViewportInputEntry = viewportInputEntries[i];
        const canvas = vtkDrivenCanvases[i];
        const internalViewportEntry = {
          ...vtkDrivenViewportInputEntry,
          canvas,
        };

        this.addVtkjsDrivenViewport(internalViewportEntry);
      }
    }
  }

  /**
   * Returns the displayed size (in device pixels) of a viewport's container:
   * the size of its box times the device pixel ratio, rounded to whole
   * pixels, the one rule by which the enable path sizes the canvas
   * (`updateCanvasSizeAndAspectRatio`) and the tiled engine sizes every
   * canvas. A rounded CSS size (`clientWidth`) differs from it by a pixel
   * where the box is not a whole number of device pixels, and the first
   * resize then drew the viewport at another size than its first frame.
   *
   * The on-screen canvas of a viewport returned by
   * getOrCreateCanvas (the .cornerstone-canvas / VTK target) can report
   * a size of 0 when the CPU render path is active and that canvas is hidden
   * in favor of the CPU canvas. Measuring the box that holds the canvas (the
   * viewport element of `getOrCreateCanvas`, whose size the canvas takes)
   * instead always reflects the real container size, so native viewports are
   * detected on container resize and their resize() (which refits the active
   * CPU/VTK canvas) actually runs.
   */
  private _getDisplayedSize(vp: EngineViewport): {
    displayedWidth: number;
    displayedHeight: number;
  } {
    const { width, height } = getDevicePixelSize(
      vp.canvas?.parentElement ?? vp.element
    );

    return { displayedWidth: width, displayedHeight: height };
  }

  /**
   * Resizes viewports that use VTK.js for rendering.
   * Only updates the VTK offscreen size when the displayed size (canvas client size in device pixels)
   * differs from the size the engine draws the viewport at (`sWidth` and `sHeight`, set here at
   * each resize). The on-screen canvas is not compared: its dimensions are updated only when the
   * VTK render result is copied in _copyToOnscreenCanvas, avoiding flicker during resize, and a
   * viewport that draws on its own CPU canvas never copies, so its on-screen canvas keeps its
   * first size and a resize back to that size would not be passed on. If a render is already
   * scheduled, that frame draws the viewports at their new size, so the viewports whose size
   * changed are told of it now: their `resize()` runs, and what they keep by the size of the
   * canvas (the canvas size of a planar viewport, its CPU canvas) follows.
   * With `keepCamera` false each viewport that is told of the new size then fits its view to
   * it (`resetViewStateForResize`), as the legacy viewports did; with `keepCamera` true it
   * keeps its view.
   */
  protected _resizeVTKViewports(
    vtkDrivenViewports: EngineViewport[],
    keepCamera = true,
    immediate = true
  ) {
    // Compute target display size (pixels the canvas is actually displayed at) for each viewport
    const viewportsNeedingResize: EngineViewport[] = [];
    for (const vp of vtkDrivenViewports) {
      const { displayedWidth, displayedHeight } = this._getDisplayedSize(vp);

      if (displayedWidth === 0 || displayedHeight === 0) {
        continue;
      }
      const renderedWidth = vp.sWidth;
      const renderedHeight = vp.sHeight;

      if (
        displayedWidth === renderedWidth &&
        displayedHeight === renderedHeight
      ) {
        continue;
      }
      viewportsNeedingResize.push(vp as EngineViewport);
    }

    if (viewportsNeedingResize.length === 0) {
      return;
    }

    for (const vp of viewportsNeedingResize) {
      const { displayedWidth, displayedHeight } = this._getDisplayedSize(vp);
      const targetWidth = Math.max(VIEWPORT_MIN_SIZE, displayedWidth);
      const targetHeight = Math.max(VIEWPORT_MIN_SIZE, displayedHeight);

      vp.sWidth = targetWidth;
      vp.sHeight = targetHeight;
    }

    if (this._animationFrameSet) {
      viewportsNeedingResize.forEach((vp) => {
        vp.resize?.();

        if (!keepCamera) {
          vp.resetViewStateForResize?.();
        }
      });
      return;
    }

    if (vtkDrivenViewports.length) {
      this._resize(vtkDrivenViewports as EngineViewport[]);
    }

    const resize = () =>
      vtkDrivenViewports.forEach((vp) => {
        vp.resize?.();

        if (!keepCamera) {
          vp.resetViewStateForResize?.();
        }
      });

    if (immediate) {
      this._resizeAndRender(vtkDrivenViewports, resize);
    } else {
      resize();
    }
  }

  /**
   * Renders all viewports.
   */
  protected _renderFlaggedViewports = (): void => {
    this._throwIfDestroyed();
    this._runBeforeRenderTasks();
    this._deferHeldViewports();

    const withOwnCanvas = this._takeViewportsWithOwnCanvas();

    this._runBeforeDrawTasksOfViewports();

    const viewports = this._getViewportsAsArray();
    const viewportsToRender = viewports.filter(
      (vp) => this._needsRender.has(vp.id) && !this._isViewportContextLost(vp)
    );

    if (viewportsToRender.length === 0) {
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
      this._runAfterRenderTasks(this._drawOnOwnCanvases(withOwnCanvas));
      return;
    }

    const renderStart = performance.now();

    this._skippedByLostContext.clear();
    let eventDetails: EventTypes.ImageRenderedEventDetail[];
    try {
      eventDetails = viewportsToRender.map((viewport) =>
        this._drawViewportOfFrame(viewport, () => {
          const detail = this.renderViewportUsingCustomOrVtkPipeline(viewport);
          if (!this._skippedByLostContext.has(viewport.id)) {
            viewport.setRendered();
          }
          return detail;
        })
      );
    } finally {
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
    }
    this._renderLateRequests();

    const waiting = viewportsToRender.map(
      (vp) =>
        this._failedDraws.has(vp) ||
        this._skippedByLostContext.has(vp.id) ||
        this._waitsForStorage(vp, renderStart)
    );

    // Trigger all events after rendering is complete
    eventDetails.forEach((eventDetail, index) => {
      if (eventDetail?.element && !waiting[index]) {
        triggerEvent(eventDetail.element, Events.IMAGE_RENDERED, eventDetail);
      }
    });

    const renderedViewports = viewportsToRender.filter(
      (_vp, index) => !waiting[index]
    );

    this._runAfterRenderTasks([
      ...renderedViewports,
      ...this._drawOnOwnCanvases(withOwnCanvas),
    ]);

    // Fidelity event after IMAGE_RENDERED so consumers can query the frame
    // that was just drawn.
    this._notifyFidelityOfRenderedViewports(renderedViewports);
    this._recordVolume3DFrameCost(renderedViewports, renderStart);
  };

  private _recordVolume3DFrameCost(
    viewports: EngineViewport[],
    loopStart: number
  ): void {
    const timed = viewports.filter(isVolume3DFrameTimed);
    if (!timed.length || !this.contextPool) {
      return;
    }
    const contextIndices = new Set(
      viewports.map((vp) => this.contextPool.getContextIndexForViewport(vp.id))
    );
    contextIndices.forEach((index) => {
      if (index === undefined) {
        return;
      }
      const gl = this.contextPool
        .getContextByIndex(index)
        ?.context.getOpenGLRenderWindow()
        .get3DContext();
      if (gl) {
        waitForGpu(gl);
      }
    });
    const frameMs = performance.now() - loopStart;
    timed.forEach((vp) => recordVolume3DPresent(vp, frameMs));
  }

  /**
   * Runs for each viewport that goes, by a removal or by a reset of the layout
   * (`setViewports`): the shared render window drops its renderer, the pool
   * forgets its size and its canvas entry in the GPU memory ledger, and the
   * shared offscreen canvas of its context shrinks to the viewports that
   * remain, so the render-buffer charge matches the canvas. The renderer goes
   * first, because the fit of the canvas renders the shared window. The render
   * buffer keeps its charge while no viewport remains. A viewport that waited
   * for WebGL has only its renderer.
   */
  protected _releaseViewportResources(viewport: EngineViewport): void {
    if (this._dropRendererWaitingForWebGL(viewport.id) || !this.contextPool) {
      return;
    }

    const viewportId = viewport.id;
    const contextIndex =
      this.contextPool.getContextIndexForViewport(viewportId);
    const contextData =
      contextIndex !== undefined
        ? this.contextPool.getContextByIndex(contextIndex)
        : null;

    if (
      contextData &&
      !viewportTypeUsesCustomRenderingPipeline(viewport.type)
    ) {
      contextData.context.removeRenderer(viewportId);
    }

    this.contextPool.removeViewport(viewportId);

    if (contextData) {
      this._fitOffScreenCanvasToContext(
        contextIndex,
        contextData.container,
        contextData.context
      );
    }
  }

  private renderViewportUsingCustomOrVtkPipeline(
    viewport: EngineViewport
  ): EventTypes.ImageRenderedEventDetail {
    // Handle custom rendering pipeline viewports
    if (viewportUsesCustomRenderingPipeline(viewport)) {
      return renderCustomPipelineViewport(viewport);
    }

    if (this._renderersWaitingForWebGL?.has(viewport.id)) {
      if (!this._drawsThroughWebGL(viewport)) {
        return this._renderWithoutWebGL(viewport);
      }

      this._attachViewportWaitingForWebGL(viewport);
    }

    // If using CPU rendering, throw error
    if (!this.contextPool) {
      throw new Error(
        'GPU not available, and using a viewport with no custom render pipeline.'
      );
    }

    // Get the context assigned to this viewport
    const assignedContextIndex = this.contextPool.getContextIndexForViewport(
      viewport.id
    );

    const contextData =
      this.contextPool.getContextByIndex(assignedContextIndex);

    const { context, container } = contextData;

    const eventDetail = this._renderViewportWithContext(
      viewport,
      context,
      container
    );
    return eventDetail;
  }

  /**
   * The frame of a viewport that waits for WebGL and has nothing for WebGL
   * to draw: what the copy of a frame of its empty renderer gives, its
   * background, with no WebGL context. The checks before it are those of a
   * frame drawn through a context, so the viewport gets the same
   * `IMAGE_RENDERED`: none while its vtk.js canvas is hidden, as a planar
   * viewport hides it while it draws on the CPU.
   */
  private _renderWithoutWebGL(
    viewport: EngineViewport
  ): EventTypes.ImageRenderedEventDetail {
    const {
      canvas,
      element,
      id: viewportId,
      renderingEngineId,
      suppressEvents,
    } = viewport;

    if (canvas.clientWidth === 0 || canvas.clientHeight === 0) {
      return;
    }

    if (
      viewport.sWidth < VIEWPORT_MIN_SIZE ||
      viewport.sHeight < VIEWPORT_MIN_SIZE
    ) {
      log.warn('Viewport is too small', viewport.sWidth, viewport.sHeight);
      return;
    }

    updateCanvasSizeAndAspectRatio(canvas, {
      width: viewport.sWidth,
      height: viewport.sHeight,
    });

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

  private _renderViewportWithContext(
    viewport: EngineViewport,
    offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow,
    offScreenCanvasContainer: OffscreenCanvasContainer
  ): EventTypes.ImageRenderedEventDetail {
    if (
      viewport.canvas.clientWidth === 0 ||
      viewport.canvas.clientHeight === 0
    ) {
      return;
    }
    // Check viewport size
    if (
      viewport.sWidth < VIEWPORT_MIN_SIZE ||
      viewport.sHeight < VIEWPORT_MIN_SIZE
    ) {
      log.warn('Viewport is too small', viewport.sWidth, viewport.sHeight);
      return;
    }

    if (viewportUsesCustomRenderingPipeline(viewport)) {
      return viewport.customRenderViewportToCanvas() as EventTypes.ImageRenderedEventDetail;
    }

    if (!this.contextPool) {
      throw new Error(
        'GPU not available, and using a viewport with no custom render pipeline.'
      );
    }

    if (isWebGLContextLost(offscreenMultiRenderWindow)) {
      this._skippedByLostContext.add(viewport.id);
      return;
    }
    this._drawViewportWithContext(
      viewport,
      offscreenMultiRenderWindow,
      offScreenCanvasContainer
    );
    const context = !isWebGLContextLost(offscreenMultiRenderWindow)
      ? offscreenMultiRenderWindow.getOpenGLRenderWindow().get3DContext()
      : null;
    if (!context) {
      this._skippedByLostContext.add(viewport.id);
      return;
    }
    const offScreenCanvas = context.canvas;

    const eventDetail = this._copyToOnscreenCanvas(viewport, offScreenCanvas);

    return eventDetail;
  }

  /**
   * Draws a viewport into the canvas of its context: the vtk.js render of its
   * renderer (and its overlay and widget renderers), without the copy to the
   * canvas of the viewport.
   */
  private _drawViewportWithContext(
    viewport: EngineViewport,
    offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow,
    offScreenCanvasContainer: OffscreenCanvasContainer
  ): void {
    // Add renderer if not already present
    if (!offscreenMultiRenderWindow.getRenderer(viewport.id)) {
      offscreenMultiRenderWindow.addRenderer({
        viewport: [0, 0, 1, 1],
        id: viewport.id,
        background: viewport.defaultOptions?.background || [0, 0, 0],
      });
    }

    const renderWindow = offscreenMultiRenderWindow.getRenderWindow();

    const view = offscreenMultiRenderWindow.getOpenGLRenderWindow();

    const originalRenderPasses = view.getRenderPasses?.();

    const viewportRenderPasses = this.getViewportRenderPasses(viewport.id);

    if (viewportRenderPasses) {
      view.setRenderPasses(viewportRenderPasses);
    }

    // Update the offscreen canvas size if needed
    this._resizeOffScreenCanvasForViewport(
      viewport,
      offScreenCanvasContainer,
      offscreenMultiRenderWindow
    );

    // Get the context index and calculate viewport specific rendering area
    const contextIndex = this.contextPool.getContextIndexForViewport(
      viewport.id
    );
    const maxSize = this.contextPool.getMaxSizeForContext(contextIndex);

    const viewportWidth = viewport.sWidth;
    const viewportHeight = viewport.sHeight;

    const interactivePresent = getVolume3DInteractivePresentSize(
      viewport,
      viewportWidth,
      viewportHeight
    );
    const renderWidth = interactivePresent?.renderWidth ?? viewportWidth;
    const renderHeight = interactivePresent?.renderHeight ?? viewportHeight;

    const xEnd = Math.min(1, renderWidth / maxSize.width);
    const yEnd = Math.min(1, renderHeight / maxSize.height);

    // Set only this renderer (and its overlay renderers) to draw.
    // Overlay renderers use the convention id = viewportId::suffix, and must
    // share the render area, which changes size during Target FPS interaction.
    const allRenderers = offscreenMultiRenderWindow.getRenderers();
    allRenderers.forEach(({ renderer: r, id }) => {
      const baseId = id.split('::')[0];
      const isOwnRenderer = baseId === viewport.id;
      r.setDraw(isOwnRenderer);
      if (isOwnRenderer) {
        r.setViewport(0, 0, xEnd, yEnd);
      }
    });

    // A frame of a drag with fewer pixels leaves the marker where it is.
    if (!interactivePresent) {
      const viewportRenderer = offscreenMultiRenderWindow.getRenderer(
        viewport.id
      );

      viewport
        .getWidgets?.()
        .forEach((widget) =>
          placeMarker(widget, viewportRenderer, renderWindow.getInteractor())
        );
    }

    // Handle widget renderers
    const widgetRenderers = this.getWidgetRenderers();
    widgetRenderers.forEach((viewportId, renderer) => {
      renderer.setDraw(viewportId === viewport.id);
    });

    try {
      renderWindow.render();
    } catch (error) {
      if (!isWebGLContextLost(offscreenMultiRenderWindow)) {
        throw error;
      }
      log.warn('WebGL context lost during draw', error);
    } finally {
      allRenderers.forEach(({ renderer: r }) => r.setDraw(false));
      widgetRenderers.forEach((_, renderer) => renderer.setDraw(false));
      if (viewportRenderPasses) {
        view.setRenderPasses(originalRenderPasses);
      }
    }
  }

  /**
   * Draws a viewport into its WebGL context without showing it: no copy to
   * the canvas of the viewport and no event. vtk.js then builds the GL
   * resources of the actors that the viewport shows (shader programs,
   * textures, the buffers of a translucent pass), so that the frame that
   * first shows them does not build them. The next render of any viewport
   * of the context draws over what it drew.
   *
   * @internal
   * @param viewportId - The viewport to draw
   * @returns false when nothing was drawn: an unknown viewport, a viewport
   *   of a custom pipeline or of a lost context, a viewport with no size,
   *   an engine with no WebGL, or a draw that threw
   */
  public prepareViewport(viewportId: string): boolean {
    const viewport = this._viewports.get(viewportId);

    // Only a render path that draws through WebGL asks, so a viewport that
    // waits for WebGL gets its context now.
    if (
      viewport &&
      !this.hasBeenDestroyed &&
      !viewportUsesCustomRenderingPipeline(viewport)
    ) {
      this._attachIfWaitingForWebGL(viewportId);
    }

    if (
      !viewport ||
      this.hasBeenDestroyed ||
      !this.contextPool ||
      viewportUsesCustomRenderingPipeline(viewport) ||
      this._isViewportContextLost(viewport) ||
      viewport.canvas.clientWidth === 0 ||
      viewport.canvas.clientHeight === 0 ||
      viewport.sWidth < VIEWPORT_MIN_SIZE ||
      viewport.sHeight < VIEWPORT_MIN_SIZE
    ) {
      return false;
    }

    const contextData = this.contextPool.getContextByIndex(
      this.contextPool.getContextIndexForViewport(viewport.id)
    );

    if (!contextData) {
      return false;
    }

    try {
      this._drawViewportWithContext(
        viewport,
        contextData.context,
        contextData.container
      );
    } catch (error) {
      this._handleFailedDraw(viewport, error);
      return false;
    }

    return true;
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
    return this._copyToOnscreenCanvas(viewport, offScreenCanvas);
  }

  private _resizeOffScreenCanvasForViewport(
    viewport: EngineViewport,
    offScreenCanvasContainer: OffscreenCanvasContainer,
    offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow
  ): void {
    const contextIndex = this.contextPool.getContextIndexForViewport(
      viewport.id
    );
    if (contextIndex === undefined) {
      return;
    }

    this.contextPool.updateViewportSize(
      viewport.id,
      viewport.sWidth,
      viewport.sHeight
    );

    // The max size can also shrink on removal: compare with the canvas.
    this._fitOffScreenCanvasToContext(
      contextIndex,
      offScreenCanvasContainer,
      offscreenMultiRenderWindow
    );
  }

  /**
   * Sizes a context's shared offscreen canvas to the largest viewport still
   * assigned to it. Each viewport renders into the bottom-left corner of that
   * canvas and is copied out using the context's max size, so a canvas larger
   * than the max size makes every viewport render into a region bigger than
   * itself and only part of it reaches the screen (the image looks zoomed in).
   */
  private _fitOffScreenCanvasToContext(
    contextIndex: number,
    offScreenCanvasContainer: OffscreenCanvasContainer,
    offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow
  ): void {
    const maxSize = this.contextPool.getMaxSizeForContext(contextIndex);

    if (
      !maxSize?.width ||
      !maxSize?.height ||
      (offScreenCanvasContainer.width === maxSize.width &&
        offScreenCanvasContainer.height === maxSize.height)
    ) {
      return;
    }

    offScreenCanvasContainer.width = maxSize.width;
    offScreenCanvasContainer.height = maxSize.height;

    offscreenMultiRenderWindow.resize();
  }

  private _copyToOnscreenCanvas(
    viewport: EngineViewport,
    offScreenCanvas: HTMLCanvasElement
  ): EventTypes.ImageRenderedEventDetail {
    const {
      element,
      canvas,
      id: viewportId,
      renderingEngineId,
      suppressEvents,
    } = viewport;
    const dWidth = viewport.sWidth;
    const dHeight = viewport.sHeight;

    // Update on-screen canvas size only when the VTK render result is available,
    // so the displayed size matches the rendered size and aspect ratio without flicker.
    updateCanvasSizeAndAspectRatio(canvas, { width: dWidth, height: dHeight });

    const onScreenContext = canvas.getContext('2d');
    if (isCanvasContextLost(onScreenContext)) {
      this._skippedByLostContext.add(viewportId);
      return;
    }

    // Get the context index for this viewport to find the max size
    const contextIndex =
      this.contextPool.getContextIndexForViewport(viewportId);
    const maxSize = this.contextPool.getMaxSizeForContext(contextIndex);

    const present = peekVolume3DInteractivePresentSize(viewport);
    const sourceWidth = present?.renderWidth ?? dWidth;
    const sourceHeight = present?.renderHeight ?? dHeight;
    const sourceY = maxSize.height - sourceHeight;

    copyWebGLCanvasToCanvas(
      onScreenContext,
      offScreenCanvas,
      0, // Source X
      sourceY, // Source Y (copy from where VTK rendered at bottom)
      sourceWidth, // Source width
      sourceHeight, // Source height
      0, // Destination X
      0, // Destination Y
      dWidth, // Destination width
      dHeight // Destination height
    );

    return {
      element,
      suppressEvents,
      viewportId,
      renderingEngineId,
      viewportStatus: viewport.viewportStatus,
    };
  }

  private _resize(viewportsDrivenByVtkJs: EngineViewport[]): void {
    // Track which contexts need resizing
    const contextsToResize = new Set<number>();

    for (const viewport of viewportsDrivenByVtkJs) {
      viewport.sx = 0;
      viewport.sy = 0;
      // Use viewport.sWidth/sHeight (set by _resizeVTKViewports to target size); do not overwrite from canvas,
      // so that we only update the on-screen canvas when the VTK result is copied in _copyToOnscreenCanvas.

      // Get the context assigned to this viewport
      const contextIndex = this.contextPool?.getContextIndexForViewport(
        viewport.id
      );

      // A viewport that waits for WebGL has no context to size yet.
      if (contextIndex === undefined) {
        continue;
      }

      // Update viewport size and check if max size changed
      const maxSizeChanged = this.contextPool.updateViewportSize(
        viewport.id,
        viewport.sWidth,
        viewport.sHeight
      );

      if (maxSizeChanged) {
        contextsToResize.add(contextIndex);
      }

      const contextData = this.contextPool.getContextByIndex(contextIndex);
      const { context: offscreenMultiRenderWindow } = contextData;
      const renderer = offscreenMultiRenderWindow.getRenderer(viewport.id);

      // Calculate viewport coordinates relative to the max size
      const maxSize = this.contextPool.getMaxSizeForContext(contextIndex);
      const xEnd = Math.min(1, viewport.sWidth / maxSize.width);
      const yEnd = Math.min(1, viewport.sHeight / maxSize.height);

      renderer.setViewport(0, 0, xEnd, yEnd);
    }

    // Resize contexts that had their max size change
    contextsToResize.forEach((contextIndex) => {
      const contextData = this.contextPool.getContextByIndex(contextIndex);
      if (contextData) {
        const { context: offscreenMultiRenderWindow, container } = contextData;
        const maxSize = this.contextPool.getMaxSizeForContext(contextIndex);

        container.width = maxSize.width;
        container.height = maxSize.height;

        offscreenMultiRenderWindow.resize();
      }
    });
  }

  private getWidgetRenderers(): Map<vtkRenderer, string> {
    const allViewports = this._getViewportsAsArray();
    const widgetRenderers = new Map();

    allViewports.forEach((vp) => {
      const widgets = vp.getWidgets ? vp.getWidgets() : [];
      widgets.forEach((widget) => {
        const renderer = widget.getRenderer ? widget.getRenderer() : null;
        if (renderer) {
          widgetRenderers.set(renderer, vp.id);
        }
      });
    });

    return widgetRenderers;
  }

  /**
   * Get the render passes for a specific viewport
   * @param viewportId - The viewport ID
   * @returns The render passes for the viewport or null
   */
  private getViewportRenderPasses(viewportId: string) {
    const viewport = this.getViewport<EngineViewport>(viewportId);
    return viewport?.getRenderPasses ? viewport.getRenderPasses() : null;
  }

  /**
   * Get the renderer for a specific viewport
   * @param viewportId - The ID of the viewport
   * @returns The vtkRenderer instance or undefined
   */
  public getRenderer(viewportId: string): vtkRenderer | undefined {
    const rendererWaitingForWebGL =
      this._renderersWaitingForWebGL?.get(viewportId);

    if (rendererWaitingForWebGL) {
      return rendererWaitingForWebGL;
    }

    const contextIndex =
      this.contextPool?.getContextIndexForViewport(viewportId);

    if (contextIndex === undefined || !this.contextPool) {
      return;
    }

    const contextData = this.contextPool.getContextByIndex(contextIndex);

    if (!contextData) {
      return;
    }

    const { context: offscreenMultiRenderWindow } = contextData;
    return offscreenMultiRenderWindow.getRenderer(viewportId);
  }

  public destroy(): void {
    super.destroy();

    if (this.contextPool) {
      this.contextPool.destroy();
    }
  }

  public getOffscreenMultiRenderWindow(
    viewportId: string
  ): VtkOffscreenMultiRenderWindow {
    // The caller draws with vtk.js in the window of the viewport.
    this._attachIfWaitingForWebGL(viewportId);

    if (!this.contextPool) {
      throw new Error('Offscreen multi render window is not available.');
    }

    const contextIndex =
      this.contextPool.getContextIndexForViewport(viewportId);

    if (contextIndex === undefined) {
      throw new Error(
        `Offscreen multi render window is not available for viewport ${viewportId}.`
      );
    }

    const contextData = this.contextPool.getContextByIndex(contextIndex);

    if (!contextData) {
      throw new Error(
        `Offscreen multi render window is not available for viewport ${viewportId}.`
      );
    }

    return contextData.context;
  }
}

export default ContextPoolRenderingEngine;
