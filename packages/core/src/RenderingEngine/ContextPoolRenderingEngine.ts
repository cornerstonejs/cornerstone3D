import BaseRenderingEngine, { VIEWPORT_MIN_SIZE } from './BaseRenderingEngine';
import WebGLContextPool from './WebGLContextPool';
import { getConfiguration } from '../init';
import Events from '../enums/Events';
import eventTarget from '../eventTarget';
import triggerEvent from '../utilities/triggerEvent';
import { coreLog } from '../utilities/logger';
import ViewportType from '../enums/ViewportType';
import viewportTypeUsesCustomRenderingPipeline, {
  viewportUsesCustomRenderingPipeline,
} from './helpers/viewportTypeUsesCustomRenderingPipeline';
import getOrCreateCanvas, {
  updateCanvasSizeAndAspectRatio,
} from './helpers/getOrCreateCanvas';
import { setElementTouchActionNone } from './helpers/elementTouchAction';
import type * as EventTypes from '../types/EventTypes';
import type {
  ViewportInput,
  InternalViewportInput,
  NormalizedViewportInput,
  IViewport,
} from '../types/IViewport';
import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type {
  IStackViewport,
  IVolumeViewport,
  OffscreenCanvasContainer,
  VtkOffscreenMultiRenderWindow,
} from '../types';
import { getViewportClassForInput } from './helpers/viewportTypeToViewportClass';
import isWebGLContextLost from './helpers/isWebGLContextLost';
import { isGenericViewport } from '../utilities/viewportCapabilities';
import {
  getVolume3DInteractivePresentSize,
  isVolume3DFrameTimed,
  peekVolume3DInteractivePresentSize,
  recordVolume3DPresent,
} from './helpers/volume3DTargetFps';

/**
 * ContextPoolRenderingEngine extends BaseRenderingEngine to provide parallel rendering
 * capabilities using multiple WebGL contexts for improved performance.
 *
 * @public
 */
const log = coreLog.getLogger('RenderingEngine', 'ContextPoolRenderingEngine');

const syncPixel = new Uint8Array(4);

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
      this.contextPool = new WebGLContextPool(webGlContextCount, this.id);
    }

    return this.contextPool;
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
   * @param viewportInputEntry - Information object used to construct and enable the viewport.
   */
  protected addVtkjsDrivenViewport(
    viewportInputEntry: InternalViewportInput
  ): void {
    const contextPool = this.ensureContextPool();
    const { element, canvas, viewportId, type, defaultOptions } =
      viewportInputEntry;

    element.tabIndex = -1;

    // Deliver touch input to cornerstone tools instead of the browser
    // (scroll, pinch-zoom, double-tap zoom). Restored in _resetViewport.
    setElementTouchActionNone(element);

    // Assign viewport to a context
    // Stack viewports can be distributed across contexts. Planar Next may mount
    // volume-backed GPU renderings, which cannot safely share volume textures
    // across WebGL contexts.
    let contextIndex = 0;
    if (type === ViewportType.STACK) {
      const contexts = contextPool.getAllContexts();
      contextIndex = this._viewports.size % contexts.length;
    }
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

    // Preserve the originally-requested (legacy) type so callers can branch on it
    // even when compat remapping changed the runtime `type` (e.g. STACK -> PLANAR_NEXT).
    (viewport as unknown as IViewport).requestedType =
      viewportInputEntry.requestedType ?? type;

    this._viewports.set(viewportId, viewport as unknown as IViewport);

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
   * Returns the displayed size (in device pixels) of a viewport's container.
   *
   * For native Generic ("next") viewports the on-screen canvas returned by
   * getOrCreateCanvas (the .cornerstone-canvas / VTK target) can report
   * clientWidth/Height === 0 when the CPU render path is active and that canvas
   * is hidden in favor of the CPU canvas. Measuring from the viewport element
   * instead always reflects the real container size, so native viewports are
   * detected on container resize and their resize() (which refits the active
   * CPU/VTK canvas) actually runs. Legacy viewports keep measuring their canvas.
   */
  private _getDisplayedSize(vp: IViewport): {
    displayedWidth: number;
    displayedHeight: number;
  } {
    const devicePixelRatio = window.devicePixelRatio || 1;
    const sizeSource = isGenericViewport(vp)
      ? vp.element
      : getOrCreateCanvas(vp.element);
    return {
      displayedWidth: Math.round(sizeSource.clientWidth * devicePixelRatio),
      displayedHeight: Math.round(sizeSource.clientHeight * devicePixelRatio),
    };
  }

  /**
   * Resizes viewports that use VTK.js for rendering.
   * Only updates the VTK offscreen size when the displayed size (canvas client size in device pixels)
   * differs from the current rendered size (canvas.width/height). The on-screen canvas dimensions
   * are updated only when the VTK render result is copied in _copyToOnscreenCanvas, avoiding
   * flicker during resize. If a render is already scheduled, resize is deferred until the next
   * resize() call.
   */
  protected _resizeVTKViewports(
    vtkDrivenViewports: IViewport[],
    keepCamera = true,
    immediate = true
  ) {
    // Compute target display size (pixels the canvas is actually displayed at) for each viewport
    const viewportsNeedingResize: (IStackViewport | IVolumeViewport)[] = [];
    for (const vp of vtkDrivenViewports) {
      const canvas = getOrCreateCanvas(vp.element);
      const { displayedWidth, displayedHeight } = this._getDisplayedSize(vp);

      if (displayedWidth === 0 || displayedHeight === 0) {
        continue;
      }
      const renderedWidth = canvas.width;
      const renderedHeight = canvas.height;

      if (
        displayedWidth === renderedWidth &&
        displayedHeight === renderedHeight
      ) {
        continue;
      }
      viewportsNeedingResize.push(vp as IStackViewport | IVolumeViewport);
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
      return;
    }

    if (vtkDrivenViewports.length) {
      this._resize(vtkDrivenViewports as (IStackViewport | IVolumeViewport)[]);
    }

    vtkDrivenViewports.forEach((vp) => {
      vp.resize?.();

      if (isGenericViewport(vp)) {
        // Generic ("next") viewports (PlanarViewport / PLANAR_NEXT) refit
        // inside their own resize() (recompute fitScale + reapply presentation
        // with scaleMode 'fit') and do NOT expose the legacy getCamera/setCamera/
        // setViewPresentation surface. Skip the legacy snapshot/restore dance.
        return;
      }

      const prevCamera = vp.getCamera();
      const rotation = vp.getRotation?.() ?? 0;
      const { flipHorizontal } = prevCamera;
      const resizeResetViewport = vp as IViewport & {
        resetCameraForResize?: () => boolean;
        resetViewStateForResize?: () => boolean;
      };

      if (resizeResetViewport.resetViewStateForResize) {
        resizeResetViewport.resetViewStateForResize();
      } else {
        resizeResetViewport.resetCameraForResize?.();
      }

      const displayArea = vp.getDisplayArea();

      if (keepCamera) {
        if (displayArea) {
          if (flipHorizontal) {
            vp.setCamera({ flipHorizontal });
          }
          if (rotation) {
            vp.setViewPresentation({ rotation });
          }
        } else {
          vp.setCamera(prevCamera);
        }
      }
    });

    if (immediate) {
      this.render();
    }
  }

  /**
   * The viewports of this frame whose render a lost WebGL context, or no
   * context while WebGL waits, skipped: their canvas keeps its image, so they
   * count as neither rendered nor drawn at a new fidelity.
   */
  private _skippedByLostContext = new Set<string>();

  /**
   * Renders the viewports that need a render.
   */
  protected _renderFlaggedViewports = (): void => {
    this._throwIfDestroyed();

    const viewports = this._getViewportsAsArray();
    const viewportsToRender = viewports.filter((vp) =>
      this._needsRender.has(vp.id)
    );

    if (viewportsToRender.length === 0) {
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
      return;
    }

    const renderStart = performance.now();

    let eventDetails: EventTypes.ImageRenderedEventDetail[];

    this._skippedByLostContext.clear();

    try {
      /** Render all viewports synchronously. */
      eventDetails = viewportsToRender.map((viewport) => {
        const eventDetail =
          this.renderViewportUsingCustomOrVtkPipeline(viewport);

        if (!this._skippedByLostContext.has(viewport.id)) {
          viewport.setRendered();
        }

        this._needsRender.delete(viewport.id);
        return eventDetail;
      });
    } finally {
      /**
       * A render that throws must not leave the frame flag set: the engine
       * would then schedule no frame again, for any viewport.
       */
      this._animationFrameSet = false;
      this._animationFrameHandle = null;
    }

    const waiting = viewportsToRender.map((vp) =>
      this._waitsForStorage(vp, renderStart)
    );

    // Trigger all events after rendering is complete
    eventDetails.forEach((eventDetail, index) => {
      if (eventDetail?.element && !waiting[index]) {
        triggerEvent(eventDetail.element, Events.IMAGE_RENDERED, eventDetail);
      }
    });

    // Fidelity event after IMAGE_RENDERED so consumers can query the frame
    // that was just drawn.
    this._notifyFidelityOfRenderedViewports(
      viewportsToRender.filter(
        (vp, index) => !waiting[index] && !this._skippedByLostContext.has(vp.id)
      )
    );

    this._recordVolume3DFrameCost(viewportsToRender, renderStart);
  };

  /**
   * Target FPS cost of this loop: from its start to its end, after the GPU
   * finished every context the loop drew on. It covers all viewports of the
   * frame and the work of the IMAGE_RENDERED handlers; annotation drawing will
   * count once it runs inside this loop.
   */
  private _recordVolume3DFrameCost(
    viewports: IViewport[],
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
   * buffer keeps its charge while no viewport remains.
   */
  protected _releaseViewportResources(viewport: IViewport): void {
    if (!this.contextPool) {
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
    viewport: IViewport
  ): EventTypes.ImageRenderedEventDetail {
    // Handle custom rendering pipeline viewports
    if (viewportUsesCustomRenderingPipeline(viewport)) {
      const eventDetail =
        viewport.customRenderViewportToCanvas() as EventTypes.ImageRenderedEventDetail;
      return eventDetail;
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
   * Renders one viewport in its context of the pool and copies the image to
   * its canvas. A context can be lost in the middle of a render, for example
   * during the upload of a large texture, and vtk.js then throws at the next
   * call that the lost context refuses: that render ends quietly, and any
   * other error is thrown on. A render skipped by a lost context, or by no
   * context while WebGL waits, copies nothing, and the canvas keeps its image.
   */
  private _renderViewportWithContext(
    viewport: IViewport,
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

    /**
     * A lost context renders nothing: vtk.js throws there, and the throw would
     * stop the renders of every other viewport. The canvas keeps its image.
     */
    if (isWebGLContextLost(offscreenMultiRenderWindow)) {
      this._skippedByLostContext.add(viewport.id);
      return;
    }

    // Add renderer if not already present
    if (!offscreenMultiRenderWindow.getRenderer(viewport.id)) {
      offscreenMultiRenderWindow.addRenderer({
        viewport: [0, 0, 1, 1],
        id: viewport.id,
        background: viewport.defaultOptions?.background || [0, 0, 0],
      });
    }

    const renderWindow = offscreenMultiRenderWindow.getRenderWindow();

    const view = renderWindow.getViews()[0];

    const originalRenderPasses = view.getRenderPasses();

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

    // Handle widget renderers
    const widgetRenderers = this.getWidgetRenderers();
    widgetRenderers.forEach((viewportId, renderer) => {
      renderer.setDraw(viewportId === viewport.id);
    });

    let lostDuringRender = false;

    try {
      renderWindow.render();
    } catch (error) {
      /** Only a loss during the render ends it quietly (see above). */
      if (!isWebGLContextLost(offscreenMultiRenderWindow)) {
        throw error;
      }

      lostDuringRender = true;
      log.warn(
        'a render ended because its WebGL context was lost during it',
        error
      );
    } finally {
      allRenderers.forEach(({ renderer: r }) => r.setDraw(false));

      widgetRenderers.forEach((_, renderer) => {
        renderer.setDraw(false);
      });

      if (originalRenderPasses) {
        view.setRenderPasses(originalRenderPasses);
      }
    }

    /**
     * A lost context can also fail its calls with no throw, so the render
     * returns normally: its offscreen canvas then holds nothing to copy.
     */
    if (lostDuringRender || isWebGLContextLost(offscreenMultiRenderWindow)) {
      this._skippedByLostContext.add(viewport.id);
      return;
    }

    const openGLRenderWindow =
      offscreenMultiRenderWindow.getOpenGLRenderWindow();
    const context = openGLRenderWindow.get3DContext();

    /** No context while WebGL waits: the image on screen stays. */
    if (!context) {
      this._skippedByLostContext.add(viewport.id);
      return undefined;
    }

    const offScreenCanvas = context.canvas;

    const eventDetail = this._copyToOnscreenCanvas(viewport, offScreenCanvas);

    return eventDetail;
  }

  /**
   * Renders a particular `Viewport`'s on screen canvas.
   * @param viewport - The `Viewport` to render.
   * @param offScreenCanvas - The offscreen canvas to render from.
   */
  protected _renderViewportFromVtkCanvasToOnscreenCanvas(
    viewport: IViewport,
    offScreenCanvas: HTMLCanvasElement
  ): EventTypes.ImageRenderedEventDetail {
    return this._copyToOnscreenCanvas(viewport, offScreenCanvas);
  }

  private _resizeOffScreenCanvasForViewport(
    viewport: IViewport,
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
    viewport: IViewport,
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
    const interactivePresent = peekVolume3DInteractivePresentSize(viewport);
    const sourceWidth = interactivePresent?.renderWidth ?? dWidth;
    const sourceHeight = interactivePresent?.renderHeight ?? dHeight;

    // Update on-screen canvas size only when the VTK render result is available,
    // so the displayed size matches the rendered size and aspect ratio without flicker.
    updateCanvasSizeAndAspectRatio(canvas, { width: dWidth, height: dHeight });

    const onScreenContext = canvas.getContext('2d');

    // Get the context index for this viewport to find the max size
    const contextIndex =
      this.contextPool.getContextIndexForViewport(viewportId);
    const maxSize = this.contextPool.getMaxSizeForContext(contextIndex);

    const sourceY = maxSize.height - sourceHeight;

    onScreenContext.drawImage(
      offScreenCanvas,
      0, // Source X
      sourceY, // Source Y (copy from where VTK rendered at bottom)
      sourceWidth, // Source width (may be smaller during Target FPS interaction)
      sourceHeight, // Source height
      0, // Destination X
      0, // Destination Y
      dWidth, // Destination width (always full on-screen size)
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

  private _resize(
    viewportsDrivenByVtkJs: (IStackViewport | IVolumeViewport)[]
  ): void {
    // Track which contexts need resizing
    const contextsToResize = new Set<number>();

    for (const viewport of viewportsDrivenByVtkJs) {
      viewport.sx = 0;
      viewport.sy = 0;
      // Use viewport.sWidth/sHeight (set by _resizeVTKViewports to target size); do not overwrite from canvas,
      // so that we only update the on-screen canvas when the VTK result is copied in _copyToOnscreenCanvas.

      // Get the context assigned to this viewport
      const contextIndex = this.contextPool.getContextIndexForViewport(
        viewport.id
      );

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
    const viewport = this.getViewport(viewportId);
    return viewport?.getRenderPasses ? viewport.getRenderPasses() : null;
  }

  /**
   * Get the renderer for a specific viewport
   * @param viewportId - The ID of the viewport
   * @returns The vtkRenderer instance or undefined
   */
  public getRenderer(viewportId: string): vtkRenderer | undefined {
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
