import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import Events from '../enums/Events';
import RenderBackends from '../enums/RenderBackends';
import renderingEngineCache from './renderingEngineCache';
import eventTarget from '../eventTarget';
import uuidv4 from '../utilities/uuidv4';
import triggerEvent from '../utilities/triggerEvent';
import { coreLog } from '../utilities/logger';
import whenIdle from '../utilities/whenIdle';
import { runNorm16LinearProbe } from './vtkClasses/norm16ExtensionGate';
import viewportTypeUsesCustomRenderingPipeline, {
  viewportUsesCustomRenderingPipeline,
} from './helpers/viewportTypeUsesCustomRenderingPipeline';
import getOrCreateCanvas from './helpers/getOrCreateCanvas';
import { skippedDrawSince } from './helpers/actorsWaitingForStorage';
import {
  setElementTouchActionNone,
  restoreElementTouchAction,
} from './helpers/elementTouchAction';
import {
  isWebGLUnavailable,
  isCornerstoneInitialized,
  getConfiguration,
  getEffectiveRenderBackend,
} from '../init';
import type EngineViewport from './EngineViewport';
import {
  getViewportClassForInput,
  throwIfRemovedViewportType,
} from './helpers/viewportTypeToViewportClass';
import PlanarViewport from './Viewports/Planar/PlanarViewport';

import type * as EventTypes from '../types/EventTypes';
import type {
  PublicViewportInput,
  InternalViewportInput,
  NormalizedViewportInput,
  IViewport,
} from '../types/IViewport';
import type {
  OffscreenCanvasContainer,
  VtkOffscreenMultiRenderWindow,
} from '../types';
import { StatsOverlay } from './helpers/stats';
import {
  detachFidelityIndicator,
  maybeAttachFidelityIndicator,
} from './helpers/fidelityIndicator';
import { convertColorArrayToRgbString } from '../utilities/convertColorArrayToRgbString';
import { unregisterVolume3DTargetFps } from './helpers/volume3DTargetFps';

// Rendering engines seem to not like rendering things less than 2 pixels per side
export const VIEWPORT_MIN_SIZE = 2;

/**
 * Base class for rendering engines that handle viewport rendering.
 * This abstract class provides the common functionality shared between
 * different rendering strategies
 *
 * @abstract
 */
const log = coreLog.getLogger('RenderingEngine', 'BaseRenderingEngine');

abstract class BaseRenderingEngine {
  /** Unique identifier for renderingEngine */
  readonly id: string;
  /** A flag which tells if the renderingEngine has been destroyed or not */
  public hasBeenDestroyed: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow;
  public offScreenCanvasContainer: OffscreenCanvasContainer;
  protected _viewports: Map<string, EngineViewport>;
  protected _needsRender = new Set<string>();
  /** The tasks that run at the start of the next frame (`runBeforeNextRender`). */
  protected _beforeRenderTasks = new Set<() => void>();
  /** The tasks that run after each frame that drew (`registerAfterRenderTask`). */
  protected _afterRenderTasks = new Set<
    (renderedViewportIds: ReadonlyArray<string>) => void
  >();
  protected _animationFrameSet = false;
  protected _animationFrameHandle: number | null = null;
  /**
   * The viewports whose last draw threw, with the message of the error that
   * was reported.
   */
  protected _failedDraws = new WeakMap<EngineViewport, string>();
  /**
   * True when CPU rendering is chosen when the engine is made: init() found
   * no WebGL on the device, or the render backend resolves to the CPU
   * (`rendering.planar.renderBackend` is 'cpu', or 'auto' while the browser
   * holds WebGL back). The engine then makes no WebGL context when it is
   * made; the first viewport that draws through WebGL makes it.
   */
  protected useCPURendering: boolean;

  /**
   * The renderers of the planar viewports that wait for WebGL, by viewport
   * id. A planar viewport mounted while CPU rendering is chosen gets a
   * renderer of its own and no place in a WebGL context, so a viewport that
   * draws on the CPU makes no context, as the 5.x stack viewport made none.
   * When it draws through WebGL, the engine gives it its context and keeps
   * the renderer (`_attachViewportWaitingForWebGL`).
   */
  protected _renderersWaitingForWebGL = new Map<string, vtkRenderer>();

  /**
   * Renders every viewport when a wait for WebGL ends, so the textures and the
   * contexts that waited are created, and the images catch up with the data
   * that loaded during the wait.
   *
   * A read of the wait during a render can find its end, for example in a tab
   * whose timer ran late, and the frame flag is still set then, so a render
   * would get no frame. The render runs once the current task ends.
   */
  private _onWebGLAvailabilityChanged = (event: Event): void => {
    const { blocked } =
      (event as CustomEvent<{ blocked: boolean }>).detail ?? {};

    if (blocked || this.hasBeenDestroyed) {
      return;
    }

    queueMicrotask(() => {
      if (!this.hasBeenDestroyed) {
        this.render();
      }
    });
  };

  /**
   * @param uid - Unique identifier for RenderingEngine
   */
  constructor(id?: string) {
    this.id = id ? id : uuidv4();
    this.useCPURendering = isWebGLUnavailable() || this._choosesCpuRendering();

    renderingEngineCache.set(this);

    if (!isCornerstoneInitialized()) {
      throw new Error(
        '@cornerstonejs/core is not initialized, run init() first'
      );
    }

    this._viewports = new Map();
    this.hasBeenDestroyed = false;
    eventTarget.addEventListener(
      Events.WEBGL_AVAILABILITY_CHANGED,
      this._onWebGLAvailabilityChanged
    );

    if (!this.useCPURendering) {
      whenIdle(() => {
        if (!this.hasBeenDestroyed) {
          runNorm16LinearProbe();
        }
      });
    }

    const config = getConfiguration();

    if (config?.debug?.statsOverlay) {
      StatsOverlay.setup();
    }
  }

  /**
   * Enables the requested viewport and add it to the viewports. It will
   * create the viewport of the requested type:
   *
   * 1) Checks if the viewport is defined already, if yes, remove it first
   * 2) Checks if the viewport is using a custom rendering pipeline, if no,
   * it calculates a new offscreen canvas with the new requested viewport
   * 3) Adds the viewport
   *
   *
   * ```
   * renderingEngine.enableElement({
   *  viewportId: viewportId,
   *  type: ViewportType.PLANAR,
   *  element,
   *  defaultOptions: {
   *    orientation: Enums.OrientationAxis.AXIAL,
   *    background: [1, 0, 1],
   *  },
   * })
   * ```
   *
   * fires Events.ELEMENT_ENABLED
   *
   * @param viewportInputEntry - viewport specifications
   */
  public enableElement(viewportInputEntry: PublicViewportInput): void {
    const viewportInput = this._normalizeViewportInputEntry(viewportInputEntry);

    this._throwIfDestroyed();
    const { element, viewportId } = viewportInput;

    // Throw error if no canvas
    if (!element) {
      throw new Error('No element provided');
    }

    // 1. Get the viewport from the list of available viewports.
    const viewport = this.getViewport(viewportId);

    // 1.a) If there is a found viewport, we remove the viewport and create a new viewport
    if (viewport) {
      this.disableElement(viewportId);
    }

    // 2.a) See if viewport uses a custom rendering pipeline.
    const { type } = viewportInput;

    const viewportUsesCustomRenderingPipeline =
      viewportTypeUsesCustomRenderingPipeline(type);

    // 2.b) Retrieving the list of viewports for calculation of the new size for
    // offScreen canvas.

    // Route based on the viewport's declared pipeline. Some viewports still
    // need VTK backing even when global CPU rendering is enabled.
    if (!viewportUsesCustomRenderingPipeline) {
      this.enableVTKjsDrivenViewport(viewportInput);
    } else {
      // 3 Add the requested viewport to rendering Engine
      this.addCustomViewport(viewportInput);
    }

    // 5. Set the background color for the canvas
    const canvas = getOrCreateCanvas(element);
    const { background } = viewportInput.defaultOptions;
    this.fillCanvasWithBackgroundColor(canvas, background);

    // 6. Product fidelity indicator for a viewport that can report fidelity (unless disabled)
    const enabledViewport = this.getViewport(viewportId);
    if (enabledViewport) {
      maybeAttachFidelityIndicator(enabledViewport);
    }
  }

  /**
   * Disables the requested viewportId from the rendering engine:
   *
   * 1) It removes the viewport from the the list of viewports
   * 2) remove the renderer from the offScreen render window if using vtk.js driven
   * rendering pipeline
   * 3) resetting the viewport to remove the canvas attributes and canvas data
   * 4) resize the offScreen appropriately (if using vtk.js driven rendering pipeline)
   *
   * fires Events.ELEMENT_ENABLED
   *
   * @param viewportId - viewport Id
   *
   */
  public disableElement(viewportId: string): void {
    this._throwIfDestroyed();
    // 1. Getting the viewport to remove it
    const viewport = this.getViewport<EngineViewport>(viewportId);

    // 2 To throw if there is no viewport stored in rendering engine
    if (!viewport) {
      log.warn(`viewport ${viewportId} does not exist`);
      return;
    }

    // 3. Reset the viewport to remove attributes, and reset the canvas
    // (also unregisters Target FPS state via _resetViewport)
    this._resetViewport(viewport);

    // 4. Remove the related renderer from the offScreenMultiRenderWindow
    if (
      !viewportTypeUsesCustomRenderingPipeline(viewport.type) &&
      this.offscreenMultiRenderWindow?.getRenderer(viewportId)
    ) {
      // Only the tiled engine has this window. A viewport that waited for
      // WebGL until its removal has no renderer in it.
      this.offscreenMultiRenderWindow.removeRenderer(viewportId);
    }

    // 5. Remove the requested viewport from the rendering engine
    this._removeViewport(viewportId);

    // 6. Avoid rendering for the disabled viewport
    this._needsRender.delete(viewportId);

    // 7. Clear RAF if no viewport is left
    const viewports = this.getViewports();
    if (!viewports.length) {
      this._clearAnimationFrame();
    }

    // Note: we should not call resize at the end of here, the reason is that
    // in batch rendering, we might disable a viewport and enable others at the same
    // time which would interfere with each other. So we just let the enable
    // to call resize, and also resize getting called by applications on the
    // DOM resize event.
  }

  public disableViewport(viewportId: string): void {
    this.disableElement(viewportId);
  }

  /**
   * It takes an array of viewport input objects including element, viewportId, type
   * and defaultOptions. It will add the viewport to the rendering engine and enables them.
   *
   *
   * ```typescript
   *renderingEngine.setViewports([
   *   {
   *     viewportId: axialViewportId,
   *     type: ViewportType.PLANAR,
   *     element: document.getElementById('axialDiv'),
   *     defaultOptions: {
   *       orientation: Enums.OrientationAxis.AXIAL,
   *     },
   *   },
   *   {
   *     viewportId: sagittalViewportId,
   *     type: ViewportType.PLANAR,
   *     element: document.getElementById('sagittalDiv'),
   *     defaultOptions: {
   *       orientation: Enums.OrientationAxis.SAGITTAL,
   *     },
   *   },
   *   {
   *     viewportId: customOrientationViewportId,
   *     type: ViewportType.PLANAR,
   *     element: document.getElementById('customOrientationDiv'),
   *     defaultOptions: {
   *       orientation: { viewPlaneNormal: [0, 0, 1], viewUp: [0, 1, 0] },
   *     },
   *   },
   * ])
   * ```
   *
   * fires Events.ELEMENT_ENABLED
   *
   * @param viewportInputEntries - Array<PublicViewportInput>
   */

  public setViewports(publicViewportInputEntries: PublicViewportInput[]): void {
    const viewportInputEntries = this._normalizeViewportInputEntries(
      publicViewportInputEntries
    );
    this._throwIfDestroyed();
    this._reset();

    // 1. Split viewports based on whether they use vtk.js or a custom pipeline.

    const vtkDrivenViewportInputEntries: NormalizedViewportInput[] = [];
    const customRenderingViewportInputEntries: NormalizedViewportInput[] = [];

    viewportInputEntries.forEach((vpie) => {
      if (!viewportTypeUsesCustomRenderingPipeline(vpie.type)) {
        vtkDrivenViewportInputEntries.push(vpie);
      } else {
        customRenderingViewportInputEntries.push(vpie);
      }
    });

    this.setVtkjsDrivenViewports(vtkDrivenViewportInputEntries);
    this.setCustomViewports(customRenderingViewportInputEntries);

    // Making sure the setViewports api also can fill the canvas
    // properly
    viewportInputEntries.forEach((vp) => {
      const canvas = getOrCreateCanvas(vp.element);
      const { background } = vp.defaultOptions;
      this.fillCanvasWithBackgroundColor(canvas, background);
    });

    this._getViewportsAsArray().forEach((viewport) => {
      maybeAttachFidelityIndicator(viewport);
    });
  }

  /**
   * Resizes the offscreen viewport and recalculates translations to on screen canvases.
   * It is up to the parent app to call the resize of the on-screen canvas changes.
   * This is left as an app level concern as one might want to debounce the changes, or the like.
   *
   * @param immediate - Whether all of the viewports should be rendered immediately.
   * @param keepCamera - Whether to keep the camera for other viewports while resizing the offscreen canvas
   */
  public resize(immediate = true, keepCamera = true): void {
    this._throwIfDestroyed();
    // 1. Get the viewports' canvases
    const viewports = this._getViewportsAsArray();

    const vtkDrivenViewports = [];
    const customRenderingViewports = [];

    viewports.forEach((vpie) => {
      if (!viewportUsesCustomRenderingPipeline(vpie)) {
        vtkDrivenViewports.push(vpie);
      } else {
        customRenderingViewports.push(vpie);
      }
    });

    if (vtkDrivenViewports.length) {
      this._resizeVTKViewports(vtkDrivenViewports, keepCamera, immediate);
    }

    if (customRenderingViewports.length) {
      this._resizeUsingCustomResizeHandler(
        customRenderingViewports,
        keepCamera,
        immediate
      );
    }
  }

  /**
   * Returns the viewport by Id
   *
   * @returns viewport
   */
  public getViewport<T = IViewport>(viewportId: string): T {
    return this._viewports?.get(viewportId) as T;
  }

  /**
   * getViewports Returns an array of all `Viewport`s on the `RenderingEngine` instance.
   *
   * @returns Array of viewports
   */
  public getViewports(): IViewport[] {
    this._throwIfDestroyed();

    return this._getViewportsAsArray();
  }

  /**
   * Renders all viewports on the next animation frame.
   *
   * fires Events.IMAGE_RENDERED
   */
  public render(): void {
    const viewports = this.getViewports();
    const viewportIds = viewports.map((vp) => vp.id);

    this._setViewportsToBeRenderedNextFrame(viewportIds);
  }

  /**
   * Renders the provided Viewport IDs.
   *
   */
  public renderViewports(viewportIds: string[]): void {
    this._setViewportsToBeRenderedNextFrame(viewportIds);
  }

  /**
   * Renders only a specific `Viewport` on the next animation frame.
   *
   * @param viewportId - The Id of the viewport.
   */
  public renderViewport(viewportId: string): void {
    this._setViewportsToBeRenderedNextFrame([viewportId]);
  }

  /**
   * Runs a task at the start of the next frame of this engine, before the
   * engine draws the viewports flagged for that frame. A viewport that the
   * task flags (`renderViewport`) draws in that same frame, not in the
   * frame after it, as it would from an animation frame of its own. A task
   * that throws is logged and the frame goes on.
   *
   * @internal
   * @param task - What to run
   * @returns A function that drops the task when it has not run yet
   */
  public runBeforeNextRender(task: () => void): () => void {
    this._beforeRenderTasks.add(task);
    this._render();

    return () => {
      this._beforeRenderTasks.delete(task);
    };
  }

  /**
   * Registers a task that runs after each frame of this engine that drew
   * viewports, with the ids of the viewports that the frame drew. It runs
   * synchronously in the animation frame of the draw, right after the
   * `IMAGE_RENDERED` events of that frame and before the frame returns, so
   * what it draws over a viewport shows in the same frame as the pixels of
   * the viewport. It is the counterpart of the tasks that run before a
   * frame. A task runs at every such frame until the returned function
   * removes it; a task that throws is logged and the frame goes on.
   *
   * @param task - What to run, with the ids of the viewports that the frame drew
   * @returns A function that removes the task
   */
  public registerAfterRenderTask(
    task: (renderedViewportIds: ReadonlyArray<string>) => void
  ): () => void {
    this._afterRenderTasks.add(task);

    return () => {
      this._afterRenderTasks.delete(task);
    };
  }

  /**
   * destroy the rendering engine. It will remove all the viewports and,
   * if the rendering engine is using the GPU, it will also destroy the GPU
   * resources.
   */
  public destroy(): void {
    if (this.hasBeenDestroyed) {
      return;
    }

    StatsOverlay.cleanup();

    const viewports = this._getViewportsAsArray();

    this._reset();

    if (this.offscreenMultiRenderWindow) {
      viewports.forEach((vp) => {
        if (
          this.offscreenMultiRenderWindow &&
          !viewportUsesCustomRenderingPipeline(vp) &&
          this.offscreenMultiRenderWindow.getRenderer(vp.id)
        ) {
          this.offscreenMultiRenderWindow.removeRenderer(vp.id);
        }
      });

      // Free up WebGL resources
      this.offscreenMultiRenderWindow.delete();

      // Make sure all references go stale and are garbage collected.
      delete this.offscreenMultiRenderWindow;
    }

    // An application can make a new engine under this id before it destroys
    // this one. The id then belongs to the new engine.
    if (renderingEngineCache.get(this.id) === this) {
      renderingEngineCache.delete(this.id);
    }

    this._afterRenderTasks.clear();
    eventTarget.removeEventListener(
      Events.WEBGL_AVAILABILITY_CHANGED,
      this._onWebGLAvailabilityChanged
    );

    this.hasBeenDestroyed = true;
  }

  /**
   * Fill the canvas with the background color
   * @param canvas - The canvas element to draw on.
   * @param backgroundColor - An array of three numbers between 0 and 1 that
   * specify the red, green, and blue values of the background color.
   */
  public fillCanvasWithBackgroundColor(
    canvas: HTMLCanvasElement,
    backgroundColor: [number, number, number]
  ): void {
    const ctx = canvas.getContext('2d');
    const fillStyle = backgroundColor
      ? convertColorArrayToRgbString(backgroundColor)
      : 'black';

    // We draw over the previous stack with the background color while we
    // wait for the next stack to load
    ctx.fillStyle = fillStyle;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  /**
   * Gives the input of a viewport with its default options. A viewport type
   * that Cornerstone3D 6.0 removed (`'stack'`, `'orthographic'`,
   * `'perspective'`) throws here, with the type to use instead, before the
   * engine changes anything.
   */
  private _normalizeViewportInputEntry(
    viewportInputEntry: PublicViewportInput
  ): NormalizedViewportInput {
    throwIfRemovedViewportType(viewportInputEntry.type);

    const { defaultOptions } = viewportInputEntry;
    let options = defaultOptions;

    if (!options || Object.keys(options).length === 0) {
      options = {
        background: [0, 0, 0],
        orientation: null,
        displayArea: null,
      };
    }

    return {
      ...viewportInputEntry,
      defaultOptions: options,
    };
  }

  private _normalizeViewportInputEntries(
    viewportInputEntries: PublicViewportInput[]
  ): NormalizedViewportInput[] {
    const normalizedViewportInputs = [];

    viewportInputEntries.forEach((viewportInput) => {
      normalizedViewportInputs.push(
        this._normalizeViewportInputEntry(viewportInput)
      );
    });

    return normalizedViewportInputs;
  }

  private _resizeUsingCustomResizeHandler(
    customRenderingViewports: EngineViewport[],
    keepCamera = true,
    immediate = true
  ) {
    // Custom-pipeline viewports own their resize/camera semantics.
    customRenderingViewports.forEach((vp) => {
      vp.resizeForRenderingEngine({ keepCamera });
    });

    if (immediate) {
      this.render();
    }
  }

  /**
   * Disables the requested viewportId from the rendering engine:
   * 1) It removes the viewport from the the list of viewports
   * 2) remove the renderer from the offScreen render window
   * 3) resetting the viewport to remove the canvas attributes and canvas data
   * 4) resize the offScreen appropriately
   *
   * @param viewportId - viewport Id
   *
   */
  private _removeViewport(viewportId: string): void {
    // 1. Get the viewport
    const viewport = this.getViewport(viewportId);
    if (!viewport) {
      log.warn(`viewport ${viewportId} does not exist`);
      return;
    }

    // 2. Delete the viewports from the the viewports
    this._viewports.delete(viewportId);
  }

  /**
   * Adds a viewport using a custom rendering pipeline to the `RenderingEngine`.
   *
   * @param viewportInputEntry - Information object used to
   * construct and enable the viewport.
   */
  private addCustomViewport(viewportInputEntry: PublicViewportInput): void {
    const { element, viewportId, type, defaultOptions } = viewportInputEntry;

    // Make the element not focusable, we use this for modifier keys to work
    element.tabIndex = -1;

    // Deliver touch input to cornerstone tools instead of the browser
    // (scroll, pinch-zoom, double-tap zoom). Restored in _resetViewport.
    setElementTouchActionNone(element);

    const canvas = getOrCreateCanvas(element);

    // Add a viewport with no offset
    const { clientWidth, clientHeight } = canvas;

    // Set the canvas to be same resolution as the client.
    // Note: This ignores devicePixelRatio for now. We may want to change it in the
    // future but it has no benefit for the Cornerstone CPU rendering pathway at the
    // moment anyway.
    if (canvas.width !== clientWidth || canvas.height !== clientHeight) {
      canvas.width = clientWidth;
      canvas.height = clientHeight;
    }

    const viewportInput = {
      id: viewportId,
      renderingEngineId: this.id,
      element, // div
      type,
      canvas,
      sx: 0, // No offset, uses own renderer
      sy: 0,
      sWidth: clientWidth,
      sHeight: clientHeight,
      defaultOptions: defaultOptions || {},
    };

    // 4. Create a proper viewport based on the type of the viewport
    const ViewportClass = getViewportClassForInput(viewportInputEntry);
    const viewport = new ViewportClass(viewportInput);

    // 5. Storing the viewports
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
   * Returns the renderer for a given viewportId.
   * @param viewportId - The Id of the viewport.
   * @returns The renderer for the viewport, or undefined for an unknown one.
   */
  public getRenderer(viewportId: string): vtkRenderer | undefined {
    return (
      this._renderersWaitingForWebGL?.get(viewportId) ??
      this.offscreenMultiRenderWindow.getRenderer(viewportId)
    );
  }

  /**
   * Returns the offscreen multi-render window used for rendering. A viewport
   * that waits for WebGL gets its place in the window first, because the
   * caller draws with vtk.js in it.
   */
  public getOffscreenMultiRenderWindow(
    viewportId?: string
  ): VtkOffscreenMultiRenderWindow {
    this._attachIfWaitingForWebGL(viewportId);

    if (!this.offscreenMultiRenderWindow) {
      throw new Error('Offscreen multi render window is not available.');
    }
    return this.offscreenMultiRenderWindow;
  }

  /**
   * Sets multiple viewports using custom rendering
   * pipelines to the `RenderingEngine`.
   *
   * @param viewportInputEntries - An array of information
   * objects used to construct and enable the viewports.
   */
  private setCustomViewports(viewportInputEntries: PublicViewportInput[]) {
    viewportInputEntries.forEach((vpie) => {
      this.addCustomViewport(vpie);
    });
  }

  /**
   * @method _getViewportsAsArray Returns an array of all viewports
   *
   * @returns Array of viewports.
   */
  protected _getViewportsAsArray(): EngineViewport[] {
    return Array.from(this._viewports.values());
  }

  /**
   * Fires the fidelity event of each rendered viewport, after
   * `IMAGE_RENDERED` (FIDELITY-EVENT-2..4). An `IMAGE_RENDERED` listener can
   * disable a viewport or destroy this engine, so a viewport that this engine
   * no longer holds is skipped: it has no renderer and no camera.
   */
  protected _notifyFidelityOfRenderedViewports(viewports: IViewport[]): void {
    viewports.forEach((viewport) => {
      if (
        this.hasBeenDestroyed ||
        this._viewports.get(viewport.id) !== viewport
      ) {
        return;
      }

      viewport.notifyFidelityStateChanged();
    });
  }

  /**
   * Whether the render of this viewport that started at `renderStart`
   * (`performance.now()`) drew no actor, because every actor waits for its
   * texture storage (see `actorsWaitingForStorage`). The engine then fires no
   * `IMAGE_RENDERED` and no fidelity event for that empty frame. When any actor
   * drew, for example a small PET over a waiting CT, the engine fires the
   * events, so the annotations follow the camera of the frame that shows.
   */
  protected _waitsForStorage(
    viewport: EngineViewport,
    renderStart: number
  ): boolean {
    const actors = viewport.getActors?.();

    // A CPU viewport does not return an array.
    return (
      Array.isArray(actors) &&
      actors.length > 0 &&
      actors.every(
        (entry) => entry?.actor && skippedDrawSince(entry.actor, renderStart)
      )
    );
  }

  /**
   * Runs the tasks of `runBeforeNextRender`, each once, in the order they
   * came. A task that one of them adds runs in the next frame.
   */
  protected _runBeforeRenderTasks(): void {
    if (!this._beforeRenderTasks.size) {
      return;
    }

    const tasks = [...this._beforeRenderTasks];

    this._beforeRenderTasks.clear();
    tasks.forEach((task) => {
      try {
        task();
      } catch (error) {
        log.error('A task before the render of a frame failed', error);
      }
    });
  }

  /**
   * Runs the tasks of `registerAfterRenderTask` with the ids of the
   * viewports that a frame drew, in the order they were registered. A frame
   * that drew no viewport runs none. A task that an earlier task removes does
   * not run; a task that one of them registers runs from the next frame.
   */
  protected _runAfterRenderTasks(
    viewports: ReadonlyArray<{ id: string }>
  ): void {
    if (!this._afterRenderTasks.size || !viewports.length) {
      return;
    }

    const renderedViewportIds = Object.freeze(
      viewports.map((viewport) => viewport.id)
    );

    [...this._afterRenderTasks].forEach((task) => {
      if (!this._afterRenderTasks.has(task)) {
        return;
      }

      try {
        task(renderedViewportIds);
      } catch (error) {
        log.error('A task after the render of a frame failed', error);
      }
    });
  }

  /**
   * Takes the viewports that hold their renders out of the frame that is
   * about to be drawn. A next viewport holds its renders while it swaps the
   * render paths of its layers, so that no frame shows a viewport that is
   * half swapped. It renders once by itself when the hold ends.
   */
  protected _deferHeldViewports(): void {
    this._needsRender.forEach((viewportId) => {
      const viewport = this._viewports.get(viewportId) as
        | { deferRenderWhileHeld?: () => boolean }
        | undefined;

      if (viewport?.deferRenderWhileHeld?.()) {
        this._needsRender.delete(viewportId);
      }
    });
  }

  /**
   * Takes the viewports that draw on a canvas of their own
   * (`drawsOnOwnCanvas`) out of the frame that is about to be drawn, for
   * `_drawOnOwnCanvases`. Their vtk.js canvas is hidden.
   */
  protected _takeViewportsWithOwnCanvas(): EngineViewport[] {
    const viewports = [...this._needsRender].flatMap(
      (viewportId) => this._viewports.get(viewportId) ?? []
    ) as EngineViewport[];
    const taken = viewports.filter((viewport) => viewport.drawsOnOwnCanvas?.());

    taken.forEach(({ id }) => this._needsRender.delete(id));

    return taken;
  }

  /**
   * Draws the viewports that draw on a canvas of their own, in the frame of the
   * engine. Each fires its own `IMAGE_RENDERED` and fidelity event, so this runs
   * when the frame of the others is over: a listener that asks for a render
   * gets the next frame. A viewport without a size is left out, as by a draw
   * through vtk.js. One that a listener of an earlier draw closed ignores
   * `render`.
   *
   * @returns the viewports that drew
   */
  protected _drawOnOwnCanvases(viewports: EngineViewport[]): EngineViewport[] {
    return viewports.filter((viewport) => {
      const { clientWidth, clientHeight } = viewport.element;

      if (clientWidth < VIEWPORT_MIN_SIZE || clientHeight < VIEWPORT_MIN_SIZE) {
        return false;
      }

      const { drawCount } = viewport;

      try {
        viewport.render();
      } catch (error) {
        log.error(`The draw of viewport ${viewport.id} failed`, error);
      }

      return viewport.drawCount !== drawCount;
    });
  }

  /**
   * Draws after a resize of these viewports, except those that drew in it: a
   * viewport with a canvas of its own draws at once when the new size clears
   * that canvas.
   *
   * @param resize - Resizes the viewports
   */
  protected _resizeAndRender(
    viewports: EngineViewport[],
    resize: () => void
  ): void {
    const drawCounts = viewports.map(({ drawCount }) => drawCount);

    resize();

    const drawn = new Set(
      viewports.filter(
        (viewport, index) => viewport.drawCount !== drawCounts[index]
      )
    );

    this.renderViewports(
      this._getViewportsAsArray()
        .filter((viewport) => !drawn.has(viewport))
        .map(({ id }) => id)
    );
  }

  /**
   * Lets the viewports of the frame that is about to be drawn bring their
   * layers up to date (`registerBeforeDrawTask` of a planar viewport), so a
   * layer that follows the view shows with the view of this frame, whatever
   * changed the view and however late.
   */
  protected _runBeforeDrawTasksOfViewports(): void {
    this._needsRender.forEach((viewportId) => {
      this._viewports.get(viewportId)?.runBeforeDrawTasks?.();
    });
  }

  /**
   * Draws one viewport of the frame and takes its request off the queue. An
   * error ends the draw of this viewport only, so the others of the frame
   * are drawn. A viewport whose draw threw is drawn again when something asks
   * for it, and not by itself, so a draw that always throws does not loop.
   *
   * @param viewport - The viewport to draw
   * @param draw - Draws it
   * @returns what `draw` returns, or undefined when it threw
   */
  protected _drawViewportOfFrame<T>(
    viewport: EngineViewport,
    draw: () => T
  ): T | undefined {
    try {
      const result = draw();

      this._failedDraws.delete(viewport);

      return result;
    } catch (error) {
      this._handleFailedDraw(viewport, error);
    } finally {
      this._needsRender.delete(viewport.id);
    }
  }

  /**
   * Reports the error of a draw through `RENDER_PATH_ERROR`, once until a draw
   * of the viewport works or fails in another way, and lets the viewport draw
   * in another way.
   */
  protected _handleFailedDraw(viewport: EngineViewport, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);

    if (this._failedDraws.get(viewport) !== message) {
      this._failedDraws.set(viewport, message);
      log.error(`The draw of viewport ${viewport.id} failed`, error);
      triggerEvent(eventTarget, Events.RENDER_PATH_ERROR, {
        renderingEngineId: this.id,
        viewportId: viewport.id,
        error,
      });
    }

    viewport.onDrawFailed?.();
  }

  /**
   * Asks for another frame when a viewport was asked for while this frame was
   * drawn, after its own draw: `_render` asked for none then, because the
   * frame was still set. Runs once the frame is not set any more. A viewport
   * whose WebGL context is lost stays flagged until the restore.
   */
  protected _renderLateRequests(): void {
    const isDrawable = (viewportId: string) => {
      const viewport = this._viewports.get(viewportId);

      return Boolean(viewport) && !this._isViewportContextLost(viewport);
    };

    if ([...this._needsRender].some(isDrawable)) {
      this._render();
    }
  }

  /**
   * Whether the engine leaves the viewport flagged now, because the WebGL
   * context that it draws through is lost.
   */
  protected _isViewportContextLost(_viewport: EngineViewport): boolean {
    return false;
  }

  private _setViewportsToBeRenderedNextFrame(viewportIds: string[]) {
    // Add the viewports to the set of flagged viewports
    viewportIds.forEach((viewportId) => {
      this._needsRender.add(viewportId);
      const viewport = this._viewports.get(viewportId);
      viewport?.setNeedsRender();
    });

    // Render any flagged viewports
    this._render();
  }

  /**
   * Sets up animation frame if necessary. A late call, from a timer or a
   * viewport that outlived the engine, asks for no frame.
   */
  private _render() {
    if (this.hasBeenDestroyed) {
      return;
    }

    // If we have viewports that need rendering and we have not already
    // set the RAF callback to run on the next frame.
    if (
      (this._needsRender.size > 0 || this._beforeRenderTasks.size > 0) &&
      !this._animationFrameSet
    ) {
      this._animationFrameHandle = window.requestAnimationFrame(
        this._renderFlaggedViewports
      );

      // Set the flag that we have already set up the next RAF call.
      this._animationFrameSet = true;
    }
  }

  /**
   * Releases what the engine holds for a viewport that goes, by a removal or by
   * a reset of the layout: for example its renderer and its GPU memory
   * entries. The base engine holds the renderer of a viewport that waits for
   * WebGL.
   *
   * @param viewport - the viewport that goes
   */
  protected _releaseViewportResources(viewport: IViewport): void {
    this._dropRendererWaitingForWebGL(viewport.id);
  }

  /**
   * Deletes the renderer of a viewport that waited for WebGL until it went.
   *
   * @returns whether the viewport waited for WebGL
   */
  protected _dropRendererWaitingForWebGL(viewportId: string): boolean {
    const renderer = this._renderersWaitingForWebGL?.get(viewportId);

    if (!renderer) {
      return false;
    }

    this._renderersWaitingForWebGL.delete(viewportId);
    renderer.delete();

    return true;
  }

  /**
   * Whether CPU rendering is chosen for this engine now: the render backend
   * resolves to the CPU, as with `rendering.planar.renderBackend: 'cpu'`.
   */
  protected _choosesCpuRendering(): boolean {
    return getEffectiveRenderBackend(undefined, this.id) === RenderBackends.CPU;
  }

  /**
   * Whether a viewport mounted now waits for WebGL: a planar viewport, which
   * can draw on the CPU, while CPU rendering is chosen. Another viewport
   * that vtk.js draws, as a 3D viewport, needs WebGL at its mount.
   */
  protected _waitsForWebGL(
    viewportInputEntry: Pick<NormalizedViewportInput, 'type'>
  ): boolean {
    const ViewportClass: unknown = getViewportClassForInput(viewportInputEntry);
    const isPlanar =
      ViewportClass === PlanarViewport ||
      (typeof ViewportClass === 'function' &&
        ViewportClass.prototype instanceof PlanarViewport);

    return isPlanar && this._choosesCpuRendering();
  }

  /**
   * Makes the renderer of a viewport that waits for WebGL, as the offscreen
   * window makes the renderer of a viewport, outside any window.
   */
  protected _addRendererWaitingForWebGL(
    viewportId: string,
    background: [number, number, number] | undefined
  ): void {
    this._renderersWaitingForWebGL.set(
      viewportId,
      vtkRenderer.newInstance({
        viewport: [0, 0, 1, 1],
        background: background ?? [0, 0, 0],
      })
    );
  }

  /**
   * Whether a viewport that waits for WebGL draws through WebGL now: its
   * vtk.js canvas shows, and vtk.js has something to draw in it, the actor
   * of a display set drawn on the GPU, a prop of the application or a
   * widget. A planar viewport hides that canvas while it draws on the CPU.
   */
  protected _drawsThroughWebGL(viewport: EngineViewport): boolean {
    const renderer = this._renderersWaitingForWebGL?.get(viewport.id);
    const { canvas } = viewport;

    if (!renderer || !canvas?.clientWidth || !canvas.clientHeight) {
      return false;
    }

    return (
      renderer.getViewProps().length > 0 ||
      (viewport.getWidgets?.().length ?? 0) > 0
    );
  }

  /**
   * Fills the canvas of a viewport that waits for WebGL with the background
   * of its renderer: what WebGL would draw for a renderer with nothing to
   * draw.
   */
  protected _fillWithBackgroundOfRenderer(viewport: EngineViewport): void {
    const [red, green, blue] = this._renderersWaitingForWebGL
      .get(viewport.id)
      .getBackground();

    this.fillCanvasWithBackgroundColor(viewport.canvas, [red, green, blue]);
  }

  /**
   * Gives a viewport that waits for WebGL its place in a WebGL context, for
   * a caller that draws with vtk.js in it. Any other viewport stays as it
   * is.
   */
  protected _attachIfWaitingForWebGL(viewportId: string | undefined): void {
    if (!viewportId || !this._renderersWaitingForWebGL?.has(viewportId)) {
      return;
    }

    const viewport = this.getViewport<EngineViewport>(viewportId);

    if (viewport) {
      this._attachViewportWaitingForWebGL(viewport);
    }
  }

  /**
   * Reset the viewport by removing the data attributes
   * and clearing the context of draw. It also emits an element disabled event
   *
   * @param viewport - The `Viewport` to render.
   */
  private _resetViewport(viewport: EngineViewport) {
    const renderingEngineId = this.id;

    const { element, canvas, id: viewportId } = viewport;

    // Restore full quality if the viewport is removed during a drag.
    unregisterVolume3DTargetFps(viewport);

    const eventDetail: EventTypes.ElementDisabledEventDetail = {
      element,
      viewport,
      viewportId,
      renderingEngineId,
    };

    detachFidelityIndicator(viewport);
    viewport.removeWidgets();

    // Trigger first before removing the data attributes, as we need the enabled
    // element to remove tools associated with the viewport
    triggerEvent(eventTarget, Events.ELEMENT_DISABLED, eventDetail);

    (
      viewport as IViewport & {
        destroy?: () => void;
      }
    ).destroy?.();

    element.removeAttribute('data-viewport-uid');
    element.removeAttribute('data-rendering-engine-uid');
    restoreElementTouchAction(element);
    this._releaseViewportResources(viewport);

    // clear drawing
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, canvas.width, canvas.height);
  }

  private _clearAnimationFrame() {
    window.cancelAnimationFrame(this._animationFrameHandle);

    this._needsRender.clear();
    this._beforeRenderTasks.clear();
    this._animationFrameSet = false;
    this._animationFrameHandle = null;
  }

  /**
   * Resets the `RenderingEngine`
   */
  private _reset() {
    const viewports = this._getViewportsAsArray();

    viewports.forEach((viewport) => {
      this._resetViewport(viewport);
    });

    this._clearAnimationFrame();

    this._viewports = new Map();
  }

  /**
   * Throws an error if trying to interact with the `RenderingEngine`
   * instance after its `destroy` method has been called.
   */
  protected _throwIfDestroyed() {
    if (this.hasBeenDestroyed) {
      throw new Error(
        'this.destroy() has been manually called to free up memory, can not longer use this instance. Instead make a new one.'
      );
    }
  }

  /**
   * Resizes viewports that use VTK.js for rendering.
   * This method must be implemented by subclasses to define their specific
   * resizing strategy.
   */
  protected abstract _resizeVTKViewports(
    vtkDrivenViewports: EngineViewport[],
    keepCamera: boolean,
    immediate: boolean
  ): void;

  /**
   * Enables a viewport to be driven by the offscreen vtk.js rendering engine.
   * This method must be implemented by subclasses to define their specific
   * viewport enabling strategy.
   *
   * @param viewportInputEntry - Information object used to
   * construct and enable the viewport.
   */
  protected abstract enableVTKjsDrivenViewport(
    viewportInputEntry: NormalizedViewportInput
  ): void;

  /**
   * Adds a viewport driven by vtk.js to the `RenderingEngine`.
   * This method must be implemented by subclasses to define their specific
   * approach to adding VTK.js driven viewports.
   *
   * @param viewportInputEntry - Information object used to construct and enable the viewport.
   * @param offscreenCanvasProperties - Optional properties for configuring the offscreen canvas.
   */
  protected abstract addVtkjsDrivenViewport(
    viewportInputEntry: InternalViewportInput,
    offscreenCanvasProperties?: unknown
  ): void;

  /**
   * Gives a viewport that waits for WebGL its place in the WebGL context of
   * the engine, with the renderer that it has had since its mount, which
   * keeps its props and its camera. The engine makes its WebGL window when
   * it has none yet.
   *
   * @param viewport - A viewport whose renderer waits for WebGL
   */
  protected abstract _attachViewportWaitingForWebGL(
    viewport: EngineViewport
  ): void;

  /**
   * Renders all viewports.
   * This method must be implemented by subclasses to define their specific
   * rendering strategy
   */
  protected abstract _renderFlaggedViewports(): void;

  /**
   * Sets multiple vtk.js driven viewports to
   * the `RenderingEngine`.
   * This method must be implemented by subclasses to define their specific
   * approach to setting multiple VTK.js driven viewports.
   *
   * @param viewportInputEntries - An array of information
   * objects used to construct and enable the viewports.
   */
  protected abstract setVtkjsDrivenViewports(
    viewportInputEntries: NormalizedViewportInput[]
  ): void;

  /**
   * Renders a particular `Viewport`'s on screen canvas.
   * This method must be implemented by subclasses to define how to copy
   * from the offscreen canvas to the onscreen canvas.
   *
   * @param viewport - The `Viewport` to render.
   * @param offScreenCanvas - The offscreen canvas to render from.
   */
  protected abstract _renderViewportFromVtkCanvasToOnscreenCanvas(
    viewport: EngineViewport,
    offScreenCanvas: HTMLCanvasElement
  ): EventTypes.ImageRenderedEventDetail;
}

export default BaseRenderingEngine;
