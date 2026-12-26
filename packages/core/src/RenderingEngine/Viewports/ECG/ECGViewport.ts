import {
  CONTENT_MODE_MEMBER,
  type ViewportContentMode,
} from '../../../internal/viewportContentMode';
import getOrCreateCanvas from '../../helpers/getOrCreateCanvas';
import type { BindingRole, LoadedData } from '../ViewportArchitectureTypes';
import BaseViewport from '../BaseViewport';
import { ViewportType } from '../../../enums';
import {
  ECG_AMPLITUDE_INDEX_SIZE,
  getDefaultECGValueRange,
  getECGFrameOfReferenceUID,
  ECG_DEFAULT_SWEEP_SPEED_MM_S,
} from './ecgWaveform';
import { getDisplaySetImageId } from '../displaySetAccess';
import imageIdToURI from '../../../utilities/imageIdToURI';
import type {
  CPUIImageData,
  ICamera,
  Mat3,
  Point2,
  Point3,
  ReferenceViewableCheck,
  ViewReference,
  ViewReferenceSpecifier,
} from '../../../types';
import { DefaultECGDataProvider } from './DefaultECGDataProvider';
import { createECGRenderPathResolver } from './ECGRenderPathResolver';
import type { ViewReferenceContext } from '../viewReferenceCompatibility';
import type {
  ECGViewState,
  ECGCanvasRenderContext,
  ECGDisplaySetAppearance,
  ECGMountOptions,
  ECGViewportInput,
  ECGWaveformPayload,
  ECGResetViewStateOptions,
} from './ECGViewportTypes';
import {
  ECG_LEAD_COPY_STRIDE,
  getECGTraceLayoutNames,
} from './ecgTraceLayouts';
import {
  createDefaultECGViewState,
  normalizeECGViewState,
} from './ecgViewportCamera';
import ECGResolvedView from './ECGResolvedView';
import {
  getViewStateKeptThroughResize,
  type ResizeCanvasSize,
} from '../viewportResizeCamera';

class ECGViewport extends BaseViewport<
  ECGViewState,
  ECGDisplaySetAppearance,
  ECGCanvasRenderContext
> {
  readonly type = ViewportType.ECG;
  readonly renderingEngineId: string;
  readonly canvas: HTMLCanvasElement;
  readonly canvasContext: CanvasRenderingContext2D;

  protected renderContext: ECGCanvasRenderContext;

  /**
   * The region of the layout cell that the user last clicked in. A point
   * that two cells of its lead hold is drawn in this cell.
   */
  private clickedRegionIndex?: number;

  /**
   * The region of the cell that each point of a shown annotation was given
   * by `isReferenceViewable`, so that `worldToCanvas` draws the whole
   * annotation in that one cell.
   */
  private pointRegions = new WeakMap<Point3, number>();

  /**
   * The height over the width of the canvas whose height the traces fill
   * without a sensitivity: the shape of the canvas when the view was fitted,
   * at the mount and at a reset of the pan and the zoom. Undefined until the
   * canvas has a size after those. A resize keeps it, so the world of the
   * traces does not change with the shape of the canvas.
   */
  private layoutAspect?: number;

  /**
   * The size of the canvas, in CSS pixels, of the last draw: the camera
   * that a resize keeps is the one of this size.
   */
  private layoutSize?: ResizeCanvasSize;

  static get useCustomRenderingPipeline(): boolean {
    return true;
  }

  getUseCustomRenderingPipeline(): boolean {
    return true;
  }

  constructor(args: ECGViewportInput) {
    super(args);
    this.renderingEngineId = args.renderingEngineId;
    this.canvas = getOrCreateCanvas(this.element);
    this.canvasContext = this.canvas.getContext('2d');
    this.dataProvider = args.dataProvider || new DefaultECGDataProvider();
    this.renderPathResolver =
      args.renderPathResolver || createECGRenderPathResolver();
    this.renderContext = {
      viewportId: this.id,
      type: 'ecg',
      renderingEngineId: this.renderingEngineId,
      element: this.element,
      canvas: this.canvas,
      canvasContext: this.canvasContext,
      // The render path reads the world geometry of the frame from here, so the
      // viewport stays the single owner of the view state and the appearance.
      getResolvedView: () => this.getResolvedView(),
    };
    this.viewState = createDefaultECGViewState({
      timeRange: [0, 1],
      valueRange: [-1, 1],
      traceLayout: args.defaultOptions?.traceLayout,
    });

    this.element.setAttribute('data-viewport-uid', this.id);
    this.element.setAttribute(
      'data-rendering-engine-uid',
      this.renderingEngineId
    );
    this.element.addEventListener('pointerdown', this.onPointerDown);
    this.resize();
  }

  /**
   * Keeps the region of the layout cell under the pointer when the user
   * clicks, for the cell choice of `worldToCanvas`.
   */
  private onPointerDown = (evt: PointerEvent): void => {
    const rect = this.element.getBoundingClientRect();
    const layout = this.getResolvedView()?.findLayoutAtCanvasPoint([
      evt.clientX - rect.left,
      evt.clientY - rect.top,
    ]);

    this.clickedRegionIndex = layout?.regionIndex;
  };

  protected override onDestroy(): void {
    this.element.removeEventListener('pointerdown', this.onPointerDown);
    this.clickedRegionIndex = undefined;
    this.pointRegions = new WeakMap();
  }

  /**
   * Replaces the mounted waveform with the provided one using the canvas ECG
   * render path.
   *
   * The view state resets to the full record with every channel visible. The
   * trace layout, the sweep speed, the sensitivity and the amplitude scale stay.
   * DISPLAY_SETS_CHANGED fires once the waveform is mounted; a newer call
   * stops this one, which then fires nothing.
   *
   * An ECG viewport shows one waveform: a call with two different display
   * sets rejects, and changes nothing (`oneWaveformError`).
   *
   * @param entries - The waveform display set to mount. It is the source,
   * unless it names its `options.role`. `options.multiplexGroupIndex`
   * (0-based) names the multiplex group to show; undefined shows the default
   * group. `options.appearance` is the
   * appearance of the waveform from its first draw (line width, grid,
   * amplitude labels, opacity), merged over the overrides set before the
   * mount; DISPLAY_SET_APPEARANCE_CHANGED fires once for it, with cause
   * `'mount'`.
   */
  async setDisplaySets(
    ...entries: Array<{
      displaySetId: string;
      options?: ECGMountOptions;
    }>
  ): Promise<void> {
    const displaySetIds = entries.map(({ displaySetId }) => displaySetId);

    if (new Set(displaySetIds).size > 1) {
      throw oneWaveformError('setDisplaySets', displaySetIds);
    }

    const isSuperseded = this.startSetDisplaySets();

    this.removeAllData();

    for (const [index, { displaySetId, options }] of entries.entries()) {
      const bound = await this.mountWaveform(
        displaySetId,
        options,
        options?.role ?? (index === 0 ? 'source' : 'overlay'),
        isSuperseded
      );

      if (!bound) {
        return;
      }
    }

    this.triggerDisplaySetsChanged(displaySetIds);
  }

  /**
   * Mounts a waveform as `setDisplaySets` mounts that entry: the view state
   * resets to its full record. Without a `role` it is the source on a
   * viewport that shows nothing. An ECG viewport shows one waveform, so on a
   * viewport that shows another one the call rejects and changes nothing
   * (`oneWaveformError`); the waveform on display mounts again in its role.
   * DISPLAY_SETS_CHANGED fires once it is mounted. Calls that race run in
   * call order, so of two waveforms added at once the first mounts and the
   * second is refused; a `setDisplaySets` that starts while it loads ends it,
   * and it binds nothing.
   *
   * @param displaySetId - The waveform display set to mount.
   * @param options - The options of its mount, as for an entry of
   * `setDisplaySets`.
   */
  async addDisplaySet(
    displaySetId: string,
    options: ECGMountOptions = {}
  ): Promise<void> {
    return this.queueAddDisplaySet(displaySetId, async (isSuperseded) => {
      const displaySetIds = [
        ...Array.from(this.bindings.keys()).filter(
          (mountedId) => mountedId !== displaySetId
        ),
        displaySetId,
      ];

      if (displaySetIds.length > 1) {
        throw oneWaveformError(
          `addDisplaySet("${displaySetId}")`,
          displaySetIds
        );
      }

      const bound = await this.mountWaveform(
        displaySetId,
        options,
        this.resolveAddRole(displaySetId, options.role),
        isSuperseded
      );

      if (bound) {
        this.triggerDisplaySetsChanged([displaySetId]);
      }
    });
  }

  /**
   * Loads and mounts one waveform with the canvas render path, the view
   * state of its full record and the appearance of its mount: the one mount
   * of `setDisplaySets` and `addDisplaySet`. Gives false, and puts the
   * overrides from before the call back, when the waveform is not bound.
   */
  private async mountWaveform(
    displaySetId: string,
    options: ECGMountOptions | undefined,
    role: BindingRole,
    isSuperseded?: () => boolean
  ): Promise<boolean> {
    const waveform = await this.loadWaveformData(displaySetId, options);

    if (isSuperseded?.()) {
      return false;
    }

    const durationMs =
      (waveform.numberOfSamples / waveform.samplingFrequency) * 1000;
    const { traceLayout, sweepSpeed, sensitivityMmMv, amplitudeScale } =
      this.viewState;

    const restoreAppearance = this.stageMountedAppearance(
      displaySetId,
      {
        visible: true,
        opacity: 1,
        lineWidth: 1,
        showGrid: true,
      },
      options?.appearance
    );
    this.layoutAspect = undefined;
    this.viewState = createDefaultECGViewState({
      timeRange: [0, durationMs],
      valueRange: getDefaultECGValueRange(waveform),
      traceLayout,
      sweepSpeed,
      sensitivityMmMv,
      amplitudeScale,
    });
    warnIfAmplitudeScaleIgnored(this.viewState);

    let bound = false;

    try {
      bound = await this.addLoadedData(
        displaySetId,
        waveform,
        { renderMode: 'signal2d', role },
        isSuperseded
      );
    } finally {
      if (!bound) {
        restoreAppearance();
      }
    }

    if (bound) {
      this.applyMountedAppearance(displaySetId);
    }

    return bound;
  }

  /**
   * The display sets that the viewport shows, in mount order, each with the
   * options of its mount, resolved: the role that it has now and the
   * multiplex group that it shows (the group of the mount option, else the
   * default group of the instance). `appearance` is not among them: it was
   * applied once, at the mount, and `getDisplaySetAppearance(displaySetId)`
   * gives the look. `other.setDisplaySets(...viewport.getDisplaySets())` on
   * another ECG viewport therefore shows the same groups of the same
   * waveforms.
   */
  override getDisplaySets(): Array<{
    displaySetId: string;
    options: ECGMountOptions;
  }> {
    return Array.from(this.bindings.entries()).map(
      ([displaySetId, binding]) => {
        const { multiplexGroupIndex } = isECGWaveformData(binding.data)
          ? binding.data
          : { multiplexGroupIndex: undefined };

        return {
          displaySetId,
          options:
            multiplexGroupIndex === undefined
              ? { role: binding.role }
              : { role: binding.role, multiplexGroupIndex },
        };
      }
    );
  }

  /**
   * Returns the names of the registered trace layouts that suit the mounted
   * waveform. See `getECGTraceLayoutNames`.
   */
  getTraceLayoutNames(): string[] {
    const waveform = this.getWaveformData();

    return getECGTraceLayoutNames(
      waveform
        ? {
            channels: waveform.channels,
            numberOfSamples: waveform.numberOfSamples,
            samplingFrequency: waveform.samplingFrequency,
          }
        : undefined
    );
  }

  /**
   * Returns the current sweep speed in mm/s (defaults to 25 mm/s).
   */
  getSweepSpeed(): number {
    return this.viewState.sweepSpeed ?? ECG_DEFAULT_SWEEP_SPEED_MM_S;
  }

  /**
   * Sets the sweep speed in mm/s and triggers a render.
   */
  setSweepSpeed(speed: number): void {
    this.setViewState({ sweepSpeed: speed });
  }

  /**
   * Returns the current amplitude sensitivity in mm/mV (or undefined for auto-fit).
   */
  getSensitivity(): number | undefined {
    return this.viewState.sensitivityMmMv;
  }

  /**
   * Sets the amplitude sensitivity in mm/mV (or undefined for auto-fit) and triggers a render.
   */
  setSensitivity(sensitivity: number | undefined): void {
    this.setViewState({ sensitivityMmMv: sensitivity });
  }

  /**
   * Returns the active ECG waveform dataset payload mounted on this viewport.
   * @returns Active waveform payload or null.
   */
  getWaveformData(): ECGWaveformPayload | null {
    return this.getWaveformBindingData() ?? null;
  }

  /**
   * The content mode of the ECG family, for the library itself: `ecg` when a
   * waveform is mounted, `empty` otherwise.
   */
  [CONTENT_MODE_MEMBER](): ViewportContentMode {
    return this.getWaveformData() ? 'ecg' : 'empty';
  }

  /**
   * Returns a view reference describing the mounted ECG dataset state.
   * With `specifier.points`, `sliceIndex` is the lead index (world Z) of the
   * first point, so that an annotation records its lead. Without points, the
   * reference covers the whole record and has no `sliceIndex`.
   * @param specifier - Optional specifier flags.
   * @returns View reference representation.
   */
  getViewReference(specifier: ViewReferenceSpecifier = {}): ViewReference {
    const displaySetId = this.getFirstBinding()?.data.id;
    const lead = specifier.points?.[0]?.[2];

    return {
      FrameOfReferenceUID: this.getFrameOfReferenceUID(),
      displaySetId,
      referencedImageId: this.getCurrentImageId(),
      ...(Number.isFinite(lead) ? { sliceIndex: Math.round(lead) } : {}),
    };
  }

  /**
   * A check that decides the record as the base class does, and then rejects
   * a reference whose lead (`sliceIndex`, see {@link getViewReference}) the
   * trace layout of the moment the check was made does not show, so that a
   * tool does not draw it. World Z of an ECG is a lead and not a place in
   * space, so the view plane normal and the plane restriction that a legacy
   * ECG viewport puts in its references are not checked, as the legacy
   * viewport does not check them.
   *
   * With `options.points`, the points of the annotation, the reference shows
   * only when, for each lead of the points, one cell of the layout holds the
   * samples of all of them (see `ECGResolvedView.findLayoutsForPoints`). The
   * viewport keeps that cell for each point, and `worldToCanvas` draws the
   * point there.
   */
  getReferenceViewableCheck(): ReferenceViewableCheck {
    const isRecordViewable = super.getReferenceViewableCheck();
    const resolvedView = this.getResolvedView();

    return (viewReference, options = {}) => {
      if (!viewReference) {
        return false;
      }
      const { sliceIndex } = viewReference;
      const recordReference: ViewReference = { ...viewReference };

      delete recordReference.sliceIndex;
      delete recordReference.viewPlaneNormal;
      delete recordReference.planeRestriction;

      if (!isRecordViewable(recordReference, options)) {
        return false;
      }
      if (!resolvedView) {
        return true;
      }
      if (
        typeof sliceIndex === 'number' &&
        !resolvedView.findLayoutForZ(sliceIndex)
      ) {
        return false;
      }
      if (!options.points?.length) {
        return true;
      }
      const layouts = resolvedView.findLayoutsForPoints(options.points);

      layouts?.forEach((layout, point) =>
        this.pointRegions.set(point, layout.regionIndex)
      );

      return !!layouts;
    };
  }

  /**
   * Returns a unique string identifier for the view reference.
   * @param _specifier - Optional specifier flags.
   * @returns String identifier.
   */
  getViewReferenceId(_specifier: ViewReferenceSpecifier = {}): string {
    return `imageId:${this.getCurrentImageId()}`;
  }

  /**
   * Sets the view reference for the viewport.
   * @param _viewRef - Target view reference.
   */
  setViewReference(_viewRef: ViewReference): void {
    // ECG viewports always show the single active waveform.
  }

  /**
   * Returns the current slice index (always 0 for 2D ECG viewports).
   * @returns Slice index 0.
   */
  getSliceIndex(): number {
    return 0;
  }

  /**
   * Returns the current zoom level of the viewport.
   * @returns Zoom level factor.
   */
  getZoom(): number {
    return (
      this.getResolvedView()?.zoom ?? Math.max(this.viewState.scale ?? 1, 0.001)
    );
  }

  protected override normalizeViewState(viewState: ECGViewState): ECGViewState {
    return normalizeECGViewState(viewState);
  }

  /**
   * Writes a patch of the view state. A patch with an `anchorCanvas` and no
   * `anchorWorld`, as a view state that was stored before the traces were
   * moved, has the centre of the traces at that point.
   *
   * @param viewStatePatch - The view state keys to change.
   */
  override setViewState(viewStatePatch: Partial<ECGViewState>): void {
    super.setViewState(
      viewStatePatch.anchorCanvas
        ? { ...viewStatePatch, anchorWorld: viewStatePatch.anchorWorld }
        : viewStatePatch
    );
  }

  protected getReferenceViewContexts(): ViewReferenceContext[] {
    const binding = this.getFirstBinding();

    if (!binding) {
      return super.getReferenceViewContexts();
    }

    return [
      {
        displaySetId: binding.data.id,
        displaySetIds: [binding.data.id],
        frameOfReferenceUID: this.getFrameOfReferenceUID(),
        imageIds: this.getImageIds(),
        currentImageIdIndex: 0,
      },
    ];
  }

  /**
   * Sets the zoom level for the viewport relative to an optional canvas point.
   * @param zoom - Scale factor to apply.
   * @param canvasPoint - Optional point in canvas space to zoom relative to.
   */
  setZoom(zoom: number, canvasPoint?: Point2): void {
    const resolvedView = this.getResolvedView();

    if (resolvedView) {
      this.applyResolvedViewState(
        resolvedView.withZoom(zoom, canvasPoint).state.viewState
      );
      return;
    }

    this.setViewState({
      scale: Math.max(zoom, 0.001),
      scaleMode: 'fit',
    });
  }

  /**
   * Returns the current 2D pan offset of the viewport.
   * @returns Array containing [x, y] pan coordinates.
   */
  getPan(): Point2 {
    return this.getResolvedView()?.pan ?? [0, 0];
  }

  /**
   * Sets the 2D pan offset for the viewport.
   * @param pan - Target [x, y] pan offset.
   */
  setPan(pan: Point2): void {
    const resolvedView = this.getResolvedView();

    if (!resolvedView) {
      return;
    }

    this.applyResolvedViewState(resolvedView.withPan(pan).state.viewState);
  }

  /**
   * Returns channel visibility state for the active ECG dataset.
   *
   * @returns Channel names paired with their current visibility state.
   */
  getVisibleChannels(): { name: string; visible: boolean }[] {
    const waveform = this.getWaveformBindingData();

    if (!waveform) {
      return [];
    }

    const visibleChannels = new Set(
      this.viewState.visibleChannels ||
        waveform.channels.map((_channel, index) => index)
    );

    return waveform.channels.map((channel, index) => ({
      name: channel.name,
      visible: visibleChannels.has(index),
    }));
  }

  /**
   * Returns the rendered ECG content dimensions in device pixels.
   *
   * @returns The ECG content width and height in device pixels.
   */
  getContentDimensions(): { width: number; height: number } {
    const resolvedView = this.getResolvedView();

    if (!resolvedView) {
      return { width: 0, height: 0 };
    }

    return {
      width: resolvedView.metrics.ecgWidth,
      height: resolvedView.metrics.ecgHeight,
    };
  }

  /**
   * Resizes the backing canvas to match the displayed viewport size, and
   * keeps the camera of the view, as the planar viewport keeps its parallel
   * scale and its focal point: the time and the amplitude at the centre of
   * the canvas stay at the centre, and the height of the canvas in units of
   * the traces stays. Across a change of the width the traces keep their
   * size in pixels and show more or less time; across a change of the height
   * they scale with the canvas. The traces keep the layout that the view
   * was fitted at (they fill the height of the canvas of the mount or of the
   * last reset), so a canvas of another shape shows the same traces with
   * room above and below them or on the sides. The zoom against the fit and
   * `getPan` read after it are those of the new size. One CAMERA_MODIFIED
   * fires when the view changed. A framing written while the element had no
   * size is set again at the new size, see `setViewFraming`.
   */
  resize(): void {
    const pending = this.takePendingViewFraming();
    const previousCamera = this.keepCameraThroughResize();
    const { clientWidth, clientHeight } = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.floor(Math.max(1, clientWidth) * dpr);
    const height = Math.floor(Math.max(1, clientHeight) * dpr);

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    this.render();

    if (previousCamera) {
      this.triggerCameraModifiedEvent(previousCamera, 'resize');
    }

    this.applyPendingViewFraming(pending);
  }

  /**
   * Writes the view state that keeps the camera of the view drawn at
   * `layoutSize` on the canvas of the size now.
   *
   * @returns The camera before the resize when the view state changed.
   */
  private keepCameraThroughResize(): ICamera | undefined {
    const previousSize = this.layoutSize;
    const nextSize = this.keepCanvasSize();

    if (!previousSize || !nextSize) {
      return;
    }

    const previousView = this.resolveViewAt(previousSize);
    const nextView = this.resolveViewAt(nextSize);

    if (!previousView || !nextView) {
      return;
    }

    const { effectiveRatio, xOffset, yOffset } = previousView.canvasTransform;
    const kept = getViewStateKeptThroughResize({
      previousSize,
      nextSize,
      previousCentre: [
        (previousSize.width / 2 - xOffset) / effectiveRatio,
        (previousSize.height / 2 - yOffset) / effectiveRatio,
      ],
      previousRatio: effectiveRatio,
      nextFitRatio: nextView.metrics.worldToCanvasRatio,
    });

    if (!kept) {
      return;
    }

    this.viewState = this.normalizeViewState({ ...this.viewState, ...kept });

    return previousView.toICamera();
  }

  /** The CSS size of the canvas that the viewport draws the waveform on. */
  protected override measureCanvasSize(): { width: number; height: number } {
    return {
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight,
    };
  }

  /**
   * Renders all active ECG bindings at the size of the canvas now, which the
   * next resize keeps the camera of.
   */
  render(): void {
    this.layoutSize = this.keepCanvasSize() ?? this.layoutSize;
    this.renderBindings();
  }

  /**
   * Called by the rendering engine render loop for custom pipeline viewports.
   */
  customRenderViewportToCanvas(): void {
    this.render();
  }

  /**
   * Resets the pan and the zoom, and optionally the time window. The layout
   * options of the view state stay. A reset of both the pan and the zoom
   * fits the traces to the canvas again: without a sensitivity they fill
   * its height. Called by `resetCamera()`, the toolbar "Reset View" button
   * and `renderingEngine.resize()` with `keepCamera` false.
   *
   * @param options - Flags controlling which view-state fields are reset.
   * @returns Always `true` for compatibility with legacy viewport contracts.
   */
  resetViewState(options?: ECGResetViewStateOptions): boolean {
    const {
      resetPan = true,
      resetZoom = true,
      resetTimeRange = false,
    } = options || {};
    const nextViewState: Partial<ECGViewState> = { scrollOffset: 0 };

    if (resetPan) {
      nextViewState.anchorWorld = undefined;
      nextViewState.anchorCanvas = [0.5, 0.5];
    }

    if (resetZoom) {
      nextViewState.scale = 1;
      nextViewState.scaleMode = 'fit';
    }

    if (resetTimeRange) {
      nextViewState.timeRange = [0, this.getDurationMs()];
    }

    if (resetPan && resetZoom) {
      this.layoutAspect = undefined;
    }

    this.setViewState(nextViewState);
    this.triggerCameraResetEvent();

    return true;
  }

  /**
   * ECG viewports have no rotation.
   */
  getRotation(): number {
    return 0;
  }

  /**
   * Scrolls the time window by `delta` window widths. Matches the Planar
   * family scroll signature.
   *
   * The scroll does nothing when the window shows the full record, which is
   * always true for a multi-column layout.
   *
   * @param delta - Number of window widths to shift (default 1).
   * @returns Promise resolving to the current source imageId.
   */
  async scroll(delta = 1): Promise<string> {
    const timeWindow = this.getResolvedView()?.timeWindow;

    if (timeWindow) {
      const windowMs = Math.max(1, timeWindow.endMs - timeWindow.startMs);
      this.scrollToTime(timeWindow.startMs + windowMs * delta);
    }

    return this.getCurrentImageId();
  }

  /**
   * Scrolls the time window so that `timeMs` is at the left edge. The window
   * keeps its width and stays inside the record.
   *
   * @param timeMs - Target start time in milliseconds.
   */
  scrollToTime(timeMs: number): void {
    const timeWindow = this.getResolvedView()?.timeWindow;
    const durationMs = this.getDurationMs();

    if (!timeWindow) {
      return;
    }

    const windowMs = Math.max(1, timeWindow.endMs - timeWindow.startMs);

    if (windowMs >= durationMs) {
      return;
    }

    const nextStart = Math.max(0, Math.min(timeMs, durationMs - windowMs));

    if (nextStart === timeWindow.startMs) {
      return;
    }

    this.setViewState({ timeRange: [nextStart, nextStart + windowMs] });
  }

  /**
   * Returns the total signal duration in milliseconds, or 0 if no waveform is loaded.
   */
  getDurationMs(): number {
    const waveform = this.getWaveformData();

    if (!waveform) {
      return 0;
    }

    return (waveform.numberOfSamples / waveform.samplingFrequency) * 1000;
  }

  /**
   * Returns the display set id bound to this viewport, if one has been loaded.
   * Use `getCurrentImageId` for the SOP image id of the waveform instance.
   */
  getSourceDisplaySetId(): string | undefined {
    return this.getFirstBinding()?.data.id;
  }

  /**
   * Returns the image id of the mounted ECG instance, if one has been loaded.
   * This is the source imageId registered for the display set, not the
   * display set id.
   */
  getCurrentImageId(): string | undefined {
    const displaySetId = this.getSourceDisplaySetId();

    return displaySetId ? getDisplaySetImageId(displaySetId) : undefined;
  }

  /**
   * ECG viewports always display index 0.
   */
  getCurrentImageIdIndex(): number {
    return 0;
  }

  /**
   * Returns the image ids for the active ECG dataset.
   */
  getImageIds(): string[] {
    const imageId = this.getCurrentImageId();

    return imageId ? [imageId] : [];
  }

  /**
   * Returns whether the viewport is rendering the specified imageId.
   */
  hasImageId(imageId: string): boolean {
    return this.getImageIds().includes(imageId);
  }

  /**
   * Returns whether the viewport is rendering the specified imageURI.
   * Whole identifiers are compared, so a UID prefix does not match.
   */
  hasImageURI(imageURI: string): boolean {
    const imageId = this.getCurrentImageId();

    return (
      !!imageId && (imageId === imageURI || imageIdToURI(imageId) === imageURI)
    );
  }

  /**
   * Returns image data compatible with the Cornerstone tools annotation system.
   * Amplitude is mapped to [0, ECG_AMPLITUDE_INDEX_SIZE) so annotation
   * index bounds checks work correctly across channels.
   */
  getImageData(): CPUIImageData | undefined {
    const waveform = this.getWaveformBindingData();

    if (!waveform) {
      return undefined;
    }

    const nSamples = waveform.numberOfSamples;
    // The Z of a world point is the channel index, plus ECG_LEAD_COPY_STRIDE
    // for each copy of a lead. The size does not depend on the layout, so a
    // tool keeps the value of a copy that the current layout does not show.
    const dimensions: Point3 = [
      nSamples,
      ECG_AMPLITUDE_INDEX_SIZE,
      ECG_LEAD_COPY_STRIDE * ECG_LEAD_COPY_STRIDE,
    ];
    const spacing: Point3 = [1, 1, 1];
    const origin: Point3 = [0, 0, 0];
    const direction: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const amplitudeOffset = ECG_AMPLITUDE_INDEX_SIZE / 2;
    const scalarData = new Int16Array(0);

    const imageData: CPUIImageData['imageData'] = {
      getDirection: () => direction,
      getDimensions: () => dimensions,
      getRange: () => [0, 1] as Point2,
      getSpacing: () => spacing,
      worldToIndex: (point: Point3) => {
        return [point[0], point[1] + amplitudeOffset, point[2]] as Point3;
      },
      indexToWorld: (point: Point3) => {
        return [point[0], point[1] - amplitudeOffset, point[2]] as Point3;
      },
    };

    return {
      dimensions,
      spacing,
      origin,
      direction,
      imageData,
      scalarData,
      hasPixelSpacing: false,
      calibration: waveform.calibration as
        | import('../../../types').IImageCalibration
        | undefined,
      preScale: { scaled: false },
      metadata: {
        Modality: 'ECG',
        FrameOfReferenceUID: this.getFrameOfReferenceUID(),
      },
    };
  }

  private async loadWaveformData(
    displaySetId: string,
    options?: { multiplexGroupIndex?: number }
  ): Promise<LoadedData<ECGWaveformPayload>> {
    const waveform = await this.dataProvider.load(displaySetId, options);

    if (!isECGWaveformData(waveform)) {
      throw new Error(
        `[ECGViewport] Loaded data for ${displaySetId} is not a valid ECG waveform`
      );
    }

    return waveform;
  }

  private getWaveformBindingData(): LoadedData<ECGWaveformPayload> | undefined {
    const binding = this.getFirstBinding();

    if (!binding || !isECGWaveformData(binding.data)) {
      return;
    }

    return binding.data;
  }

  /**
   * Builds the resolved view of the current frame from the mounted waveform,
   * the canvas geometry, the view state and the data appearance. It does not
   * read the mounted rendering, so a transform is correct before the first
   * draw (GENVIEW-VIEW-2). The canvas has the size that the view is framed
   * at, the last size that it had while the element has none (see
   * `getFramingCanvasSize`).
   */
  getResolvedView(): ECGResolvedView | undefined {
    return this.resolveViewAt(this.getFramingCanvasSize());
  }

  /**
   * The view resolved on a canvas of the given size in CSS pixels, with the
   * layout that the view was fitted at. The first resolve on a canvas with
   * a size after a mount or a reset fits the layout to that canvas.
   */
  private resolveViewAt(size: ResizeCanvasSize): ECGResolvedView | undefined {
    const waveform = this.getWaveformBindingData();

    if (!waveform) {
      return;
    }

    const { width, height } = size;

    if (this.layoutAspect === undefined && width > 0 && height > 0) {
      this.layoutAspect = height / width;
    }

    return new ECGResolvedView({
      viewState: this.viewState,
      canvas: {
        clientWidth: width,
        clientHeight: height,
        width: this.canvas.width,
        height: this.canvas.height,
      },
      layoutAspect: this.layoutAspect,
      appearance: this.getEffectiveDisplaySetAppearance(waveform.id),
      frameOfReferenceUID: getECGFrameOfReferenceUID(this.getCurrentImageId()),
      waveform,
      preferredRegionIndex: this.clickedRegionIndex,
      pointRegions: this.pointRegions,
    });
  }

  /**
   * Applies a resolved ECG view state through the canonical mutation path.
   */
  private applyResolvedViewState(nextViewState: ECGViewState): void {
    this.setViewState(nextViewState);
  }
}

export default ECGViewport;

function isECGWaveformData(
  data: LoadedData
): data is LoadedData<ECGWaveformPayload> {
  if (typeof data !== 'object' || data === null || data.type !== 'ecg') {
    return false;
  }

  const waveform = data as Record<string, unknown>;

  return (
    Array.isArray(waveform.channels) &&
    typeof waveform.numberOfSamples === 'number' &&
    typeof waveform.samplingFrequency === 'number' &&
    typeof waveform.numberOfChannels === 'number'
  );
}

/**
 * The error of a call that would show more than one waveform: the ECG
 * render path draws the waveform of one display set.
 */
function oneWaveformError(call: string, displaySetIds: string[]): Error {
  return new Error(
    `[ECGViewport] An ECG viewport shows one waveform, and ${call} would show ${displaySetIds.length}: ` +
      `${displaySetIds.map((displaySetId) => `"${displaySetId}"`).join(', ')}. ` +
      'Mount one with setDisplaySets({ displaySetId }), which shows it in place of the waveform on display, ' +
      'and show the others in other ECG viewports.'
  );
}

/**
 * A set sensitivity is the clinical gain, so `amplitudeScale` has no effect
 * with it (ECG-U-1). Warns once when a view state has both.
 */
let warnedAmplitudeScale = false;
function warnIfAmplitudeScaleIgnored(viewState: ECGViewState): void {
  const { amplitudeScale, sensitivityMmMv } = viewState;

  if (
    warnedAmplitudeScale ||
    !sensitivityMmMv ||
    amplitudeScale === undefined ||
    amplitudeScale === 1
  ) {
    return;
  }
  warnedAmplitudeScale = true;
  console.warn(
    `[ECG] amplitudeScale ${amplitudeScale} has no effect with sensitivityMmMv ${sensitivityMmMv}`
  );
}
