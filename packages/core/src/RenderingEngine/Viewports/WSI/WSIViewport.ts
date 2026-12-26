import {
  CONTENT_MODE_MEMBER,
  type ViewportContentMode,
} from '../../../internal/viewportContentMode';
import { ViewportStatus, ViewportType } from '../../../enums';
import type {
  CPUIImageData,
  ICamera,
  Point2,
  Point3,
  ViewReference,
  ViewReferenceSpecifier,
} from '../../../types';
import type {
  WSIMapLike,
  WSIMapViewLike,
  WSIViewerLike,
} from '../../../utilities/WSIUtilities';
import type * as EventTypes from '../../../types/EventTypes';
import type { BindingRole, LoadedData } from '../ViewportArchitectureTypes';
import getOrCreateCanvas from '../../helpers/getOrCreateCanvas';
import BaseViewport from '../BaseViewport';
import { viewportProjection } from '../viewportProjection';
import type { ViewReferenceContext } from '../viewReferenceCompatibility';
import { updatePlaneRestriction } from '../../../utilities/updatePlaneRestriction';
import { DefaultWSIDataProvider } from './DefaultWSIDataProvider';
import { createWSIRenderPathResolver } from './WSIRenderPathResolver';
import type {
  WSIDisplaySetAppearance,
  WSIMountOptions,
  WSIPayload,
  WSIResetViewStateOptions,
  WSIViewState,
  WSIViewportRenderContext,
  WSIViewportInput,
  WSIRendering,
} from './WSIViewportTypes';
import {
  buildWSIImageData,
  computeWSITransforms,
  indexToWorldWSIMetadata,
  worldToIndexWSIMetadata,
} from './wsiTransformUtils';
import WSIResolvedView from './WSIResolvedView';

/** A view of the map that a camera event told of. */
type ToldMapView = {
  map: WSIMapLike;
  /** The centre, the resolution and the rotation of the map. */
  pose: number[];
  /** The size of the map, or the last one while it has none. */
  size?: number[];
  camera: ICamera;
};

export default class WSIViewport extends BaseViewport<
  WSIViewState,
  WSIDisplaySetAppearance,
  WSIViewportRenderContext
> {
  readonly type = ViewportType.WHOLE_SLIDE;
  readonly renderingEngineId: string;
  modality = 'SM';

  /**
   * The canvas of the viewport element, as on the legacy viewport, for the
   * tools that read its size. The microscopy viewer draws the slide, so this
   * canvas holds no pixels of it.
   */
  readonly canvas: HTMLCanvasElement;

  protected renderContext: WSIViewportRenderContext;

  /**
   * The view that the last camera event told of, or the one that the slide
   * opened with: what the map shows is compared with it (`tellMapView`).
   */
  private toldView?: ToldMapView;

  static get useCustomRenderingPipeline(): boolean {
    return true;
  }

  getUseCustomRenderingPipeline(): boolean {
    return true;
  }

  constructor(args: WSIViewportInput) {
    super(args);
    this.renderingEngineId = args.renderingEngineId;
    this.canvas = args.canvas || getOrCreateCanvas(this.element);
    this.element.style.position = this.element.style.position || 'relative';
    this.element.style.overflow = 'hidden';
    this.element.style.background = this.element.style.background || '#000';
    this.dataProvider = args.dataProvider || new DefaultWSIDataProvider();
    this.renderPathResolver =
      args.renderPathResolver || createWSIRenderPathResolver();
    this.renderContext = {
      viewportId: this.id,
      renderingEngineId: this.renderingEngineId,
      type: 'wsi',
      element: this.element,
      canvas: this.canvas,
      onMapComplete: (displaySetId, hasPicture) => {
        if (displaySetId === this.getCurrentBinding()?.data.id) {
          this.markMapComplete(hasPicture);
        }
      },
      onMapFrame: (displaySetId) => {
        if (displaySetId === this.getCurrentBinding()?.data.id) {
          this.tellMapView();
        }
      },
    };
    this.viewState = {
      rotation: 0,
    };

    this.element.setAttribute('data-viewport-uid', this.id);
    this.element.setAttribute(
      'data-rendering-engine-uid',
      this.renderingEngineId
    );
  }

  /**
   * Clamps the resolution. The zoom is a level of the map, which can be 0 and
   * below, so it stays as it is, as on the legacy viewport. A view state
   * without a zoom keeps none, so that a mount keeps the view that the
   * microscopy viewer fits to the canvas.
   */
  protected override normalizeViewState(camera: WSIViewState): WSIViewState {
    return {
      ...camera,
      zoom: typeof camera.zoom === 'number' ? camera.zoom : undefined,
      centerIndex: camera.centerIndex
        ? [camera.centerIndex[0], camera.centerIndex[1]]
        : camera.centerIndex,
      resolution:
        typeof camera.resolution === 'number'
          ? Math.max(camera.resolution, 0.000001)
          : camera.resolution,
      rotation: camera.rotation ?? 0,
    };
  }

  /**
   * Mounts the slides. The slides on display leave at once, with their view,
   * also when a new one then does not load. The microscopy viewer fits each
   * slide to the canvas, as on the legacy viewport, so another slide opens
   * whole and straight. A view that is set while it loads is the view that it
   * opens with. DISPLAY_SETS_CHANGED fires once the slides are mounted; a
   * newer call stops this one, which then fires nothing. The option
   * `appearance` of an entry is the appearance of the slide from its first
   * draw (its window, average white and opacity), merged over the overrides
   * set before the mount; DISPLAY_SET_APPEARANCE_CHANGED fires once for it,
   * with cause `'mount'`. The first entry is the source and the others are
   * overlays, unless an entry names its `role`. Each slide has a microscopy
   * viewer of its own, over the slides before it, and every slide shows the
   * view state of the viewport; the view and the calls without a display
   * set id are those of the source.
   */
  async setDisplaySets(
    ...entries: Array<{
      displaySetId: string;
      options?: WSIMountOptions;
    }>
  ): Promise<void> {
    const isSuperseded = this.startSetDisplaySets();

    this.removeAllData();

    for (const [index, { displaySetId, options }] of entries.entries()) {
      const bound = await this.mountSlide(
        displaySetId,
        options,
        options?.role ?? (index === 0 ? 'source' : 'overlay'),
        isSuperseded
      );

      if (!bound) {
        return;
      }
    }

    this.syncCameraFromView();
    this.tellMapView();
    this.triggerDisplaySetsChanged(
      entries.map(({ displaySetId }) => displaySetId)
    );
  }

  /**
   * Mounts one more slide as `setDisplaySets` mounts that entry, and leaves
   * the slides on display as they are. Without a `role` it is the source on
   * a viewport that shows nothing, else an overlay over the slides on
   * display, with the view of the source. DISPLAY_SETS_CHANGED fires once
   * it is mounted. The calls take effect in call order: an add made while a
   * `setDisplaySets` or another add is pending waits for it, and a
   * `setDisplaySets` that starts later ends it (`queueAddDisplaySet`).
   *
   * @param displaySetId - The slide display set to mount.
   * @param options - The options of its mount, as for an entry of
   * `setDisplaySets`.
   */
  async addDisplaySet(
    displaySetId: string,
    options: WSIMountOptions = {}
  ): Promise<void> {
    return this.queueAddDisplaySet(displaySetId, async (isSuperseded) => {
      this.syncCameraFromView();

      const bound = await this.mountSlide(
        displaySetId,
        options,
        this.resolveAddRole(displaySetId, options.role),
        isSuperseded
      );

      if (!bound) {
        return;
      }

      this.syncCameraFromView();
      this.tellMapView();
      this.triggerDisplaySetsChanged([displaySetId]);
    });
  }

  /**
   * Mounts one slide with the microscopy render path and the appearance of
   * its mount, the one mount of `setDisplaySets` and `addDisplaySet`. Gives
   * false, and puts the overrides from before the call back, when the slide
   * is not bound.
   */
  private async mountSlide(
    displaySetId: string,
    options: WSIMountOptions | undefined,
    role: BindingRole,
    isSuperseded?: () => boolean
  ): Promise<boolean> {
    const restoreAppearance = this.stageMountedAppearance(
      displaySetId,
      { visible: true, opacity: 1 },
      options?.appearance
    );
    let bound = false;

    try {
      bound = await this.bindDisplaySet(
        displaySetId,
        { renderMode: 'wsi2d', role },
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
   * An empty viewport has no data, as an empty planar viewport. The last slide
   * takes its view along: the zoom, the place and the rotation mean nothing on
   * the slide that comes next.
   */
  protected override removeDisplaySetBinding(displaySetId: string): void {
    const isMounted = this.bindings.has(displaySetId);

    super.removeDisplaySetBinding(displaySetId);

    if (!this.bindings.size) {
      this.viewportStatus = ViewportStatus.NO_DATA;

      if (isMounted) {
        this.viewState = { rotation: 0 };
      }
    }
  }

  /**
   * The display sets that the viewport shows, in mount order, each with the
   * options of its mount: the role that it has now. `appearance` is not
   * among them: it was applied once, at the mount, and
   * `getDisplaySetAppearance(displaySetId)` gives the look.
   * `other.setDisplaySets(...viewport.getDisplaySets())` on another whole
   * slide viewport therefore shows the same slides in the same roles.
   */
  override getDisplaySets(): Array<{
    displaySetId: string;
    options: WSIMountOptions;
  }> {
    return Array.from(this.bindings.entries()).map(
      ([displaySetId, binding]) => ({
        displaySetId,
        options: { role: binding.role },
      })
    );
  }

  computeTransforms() {
    return computeWSITransforms(this.getWSIData()?.metadata);
  }

  getImageData(): CPUIImageData | null {
    const data = this.getWSIData();

    return buildWSIImageData({
      metadata: data?.metadata,
      modality: this.modality,
      frameOfReferenceUID: data?.frameOfReferenceUID,
    });
  }

  hasImageURI(imageURI: string): boolean {
    if (!imageURI) {
      return false;
    }

    return this.getWSIData()?.imageURISet.has(imageURI) || false;
  }

  /**
   * Writes a patch of the view state to the map view. A patch with a
   * resolution and no zoom drops the zoom, so that the map does not set the
   * old zoom again over the new resolution. In a patch with both the
   * resolution is the scale, unless the zoom is another level than the one of
   * that resolution: a stored view state comes back as it was, and one that
   * was read and given another zoom takes the zoom.
   */
  setViewState(cameraPatch: Partial<WSIViewState>): void {
    this.tellMapView();
    this.syncCameraFromView();

    const view = this.getView();
    if (!view) {
      super.setViewState(cameraPatch);
      return;
    }

    const nextPatch: Partial<WSIViewState> = {};

    if (typeof cameraPatch.zoom === 'number') {
      nextPatch.zoom = cameraPatch.zoom;
    }

    if (cameraPatch.centerIndex) {
      nextPatch.centerIndex = [
        cameraPatch.centerIndex[0],
        cameraPatch.centerIndex[1],
      ];
    }

    if (typeof cameraPatch.rotation === 'number') {
      nextPatch.rotation = cameraPatch.rotation;
    }

    if (typeof cameraPatch.resolution === 'number') {
      nextPatch.resolution = Math.max(cameraPatch.resolution, 0.000001);

      if (typeof cameraPatch.zoom !== 'number') {
        nextPatch.zoom = undefined;
      }
    }

    super.setViewState(nextPatch);
  }

  /**
   * The view state, read from the map while a slide is mounted: the map
   * changes its view by itself when the microscopy viewer fits the slide to
   * its new size, and by a drag in the overview.
   */
  override getViewState(): WSIViewState {
    const view = this.getView();

    return view ? this.readViewState(view) : this.viewState;
  }

  /**
   * The view of the map now. Its view state has the resolution of the map and
   * no zoom level, so a view made from it with another pan or rotation keeps
   * the resolution as it is.
   */
  getResolvedView(): WSIResolvedView | undefined {
    const view = this.getView();
    const data = this.getWSIData();

    if (!view || !data) {
      return;
    }

    const { width, height } = this.getFramingCanvasSize();

    return new WSIResolvedView({
      viewState: { ...this.readViewState(view), zoom: undefined },
      canvasHeight: height,
      canvasWidth: width,
      frameOfReferenceUID: data.frameOfReferenceUID,
      metadata: data.metadata,
      view,
      slideRotation: this.getWSIRendering()?.slideRotation,
      fitResolution: this.getFitResolution(view),
    });
  }

  /**
   * The map resolution at which the microscopy viewer fits the slide to the
   * canvas when it mounts it, as `View.fit` computes it: the extent of the
   * map projection, turned by the rotation that the viewer gives the slide,
   * fills the canvas, and a view that snaps resolutions snaps it towards the
   * larger one. It is computed, not kept from the mount: the viewer fits the
   * view again after the mount, when its map has a size. The rotation of the
   * view state does not change it, so a zoom means the same on a turned slide:
   * the view caps a resolution at the canvas turned by its rotation now, and
   * the cap here is that of the mount. The canvas is the size that the view is
   * framed at, the last size that it had while the element has none (see
   * `getFramingCanvasSize`).
   *
   * @param view - The map view.
   * @returns The resolution, or undefined without a canvas or an extent.
   */
  private getFitResolution(view: WSIMapViewLike): number | undefined {
    const extent = view.getProjection?.()?.getExtent?.();
    const { width: canvasWidth, height: canvasHeight } =
      this.getFramingCanvasSize();

    if (!extent || !canvasWidth || !canvasHeight) {
      return;
    }

    const slideRotation = this.getWSIRendering()?.slideRotation ?? 0;
    const cos = Math.abs(Math.cos(slideRotation));
    const sin = Math.abs(Math.sin(slideRotation));
    const width = extent[2] - extent[0];
    const height = extent[3] - extent[1];
    const resolution = Math.max(
      (width * cos + height * sin) / canvasWidth,
      (width * sin + height * cos) / canvasHeight
    );

    const constrained = view.getConstrainedResolution?.(resolution, 1);

    if (constrained === undefined || constrained >= resolution) {
      return constrained ?? resolution;
    }

    return Math.min(
      resolution,
      Math.max(
        width / (canvasWidth * cos + canvasHeight * sin),
        height / (canvasWidth * sin + canvasHeight * cos)
      ),
      view.getMaxResolution?.() ?? Infinity
    );
  }

  getCurrentImageId(): string | undefined {
    return this.getWSIData()?.imageIds[0];
  }

  /**
   * The content mode of the whole slide family, for the library itself:
   * `wholeSlide` once a slide is mounted, `empty` before.
   */
  [CONTENT_MODE_MEMBER](): ViewportContentMode {
    return this.getSourceBinding() ? 'wholeSlide' : 'empty';
  }

  /**
   * A reference to the slide and to a place on it: the point at the centre of
   * the canvas, and with `points`, as those of an annotation, their plane
   * restriction, whose point is the first of them. `setViewReference` goes to
   * that place.
   */
  getViewReference(specifier: ViewReferenceSpecifier = {}): ViewReference {
    const reference: ViewReference = {
      FrameOfReferenceUID: this.getFrameOfReferenceUID(),
      displaySetId: this.getCurrentBinding()?.data.id,
      referencedImageId: this.getCurrentImageId(),
      sliceIndex: 0,
      cameraFocalPoint: this.getResolvedView()?.toICamera().focalPoint,
    };

    updatePlaneRestriction(specifier.points, reference, specifier);

    return reference;
  }

  /**
   * Brings the place of a reference to the centre of the canvas, as far as the
   * edges of the slide allow, at the same zoom and rotation: the point of its
   * plane restriction, which an annotation has, else its focal point. A
   * reference to another slide, or one without a place, moves nothing.
   */
  setViewReference(viewRef: ViewReference): void {
    const point = viewRef?.planeRestriction?.point ?? viewRef?.cameraFocalPoint;
    const metadata = this.getWSIData()?.metadata;

    if (
      !metadata ||
      !point?.every(Number.isFinite) ||
      !this.isReferenceViewable(viewRef, { withNavigation: true })
    ) {
      return;
    }

    const [column, row] = worldToIndexWSIMetadata(metadata, point);

    // The map has the pixel of column x and row y at the point [x, -y].
    this.setViewState({ centerIndex: [column, -row] });
  }

  getFrameNumber(): number {
    return 1;
  }

  async setFrameNumber(_frameNumber: number): Promise<void> {
    // No-op for current whole-slide workflows.
  }

  /**
   * Shows the whole slide again, in the orientation of its file: the zoom, the
   * pan and the rotation go back to those that the slide opens with, and one
   * CAMERA_MODIFIED and then CAMERA_RESET fire. The options keep a part of the
   * view, as those of a planar viewport do. The map shows no border of a turned
   * slide, so with `resetRotation: false` it shows a turned slide as large as
   * it needs to be to fill the canvas.
   *
   * It goes through the framing, so a reset of a hidden viewport fits the slide
   * to the size that the viewport shows with. In a viewport without a slide it
   * drops the view that was set for the next one.
   *
   * @param options - Which parts of the view are reset, by default all.
   * @returns Always true.
   */
  resetViewState(options: WSIResetViewStateOptions = {}): boolean {
    const { resetPan = true, resetZoom = true, resetRotation = true } = options;
    const view = this.getView();

    if (view) {
      view.cancelAnimations?.();
      this.setViewFraming({
        ...(resetPan && { pan: [0, 0] }),
        ...(resetZoom && { zoom: 1 }),
        ...(resetRotation && { rotation: 0 }),
      });
    } else {
      this.setViewState({
        ...(resetPan && { centerIndex: undefined }),
        ...(resetZoom && { zoom: undefined, resolution: undefined }),
        ...(resetRotation && { rotation: 0 }),
      });
    }

    this.triggerCameraResetEvent();

    return true;
  }

  getNumberOfSlices(): number {
    return 1;
  }

  /**
   * Gives the map the size of the element. The map keeps its resolution and
   * its centre as far as the edges of the slide allow, and one CAMERA_MODIFIED
   * fires with the cause `'resize'`: the zoom and the pan against the fit
   * change with the size.
   */
  resize(): void {
    if (this.isDestroyed) {
      return;
    }

    const pending = this.takePendingViewFraming();

    this.resizeBindings();
    this.render();
    this.tellMapView();
    this.applyPendingViewFraming(pending);
  }

  worldToIndexWSI(point: Point3): Point2 {
    const rendering = this.getWSIRendering();
    const affine = rendering?.viewer.getAffine();
    const transformUtils = rendering?.transformUtils;

    if (!transformUtils || !affine) {
      throw new Error(
        `[WSIViewport] Cannot convert world to index for viewport ${this.id} because the WSI transform runtime is not ready.`
      );
    }

    const pixelCoords = transformUtils.applyInverseTransform({
      coordinate: [point[0], point[1]],
      affine,
    });

    return [pixelCoords[0], pixelCoords[1]];
  }

  indexToWorldWSI(point: Point2): Point3 {
    const rendering = this.getWSIRendering();
    const affine = rendering?.viewer.getAffine();
    const transformUtils = rendering?.transformUtils;

    if (!transformUtils || !affine) {
      throw new Error(
        `[WSIViewport] Cannot convert index to world for viewport ${this.id} because the WSI transform runtime is not ready.`
      );
    }

    const sliceCoords = transformUtils.applyTransform({
      coordinate: [point[0], point[1]],
      affine,
    });

    return [sliceCoords[0], sliceCoords[1], 0];
  }

  worldToIndex(point: Point3): Point3 {
    return worldToIndexWSIMetadata(this.getWSIData()?.metadata, point);
  }

  indexToWorld(point: Point3): Point3 {
    return indexToWorldWSIMetadata(this.getWSIData()?.metadata, point);
  }

  /**
   * The rotation of the view in degrees on top of the orientation of the
   * slide, as the view state gives it. It is 0 until the view is turned.
   */
  getRotation(): number {
    this.syncCameraFromView();

    return this.viewState.rotation ?? 0;
  }

  getSliceIndex(): number {
    return 0;
  }

  getView(): WSIMapViewLike | undefined {
    const rendering = this.getWSIRendering();
    const view = rendering?.map.getView();

    if (!view || typeof window === 'undefined') {
      return view;
    }

    const anyWindow = window as Window & {
      map?: WSIMapLike;
      viewer?: WSIViewerLike;
      view?: WSIMapViewLike;
      wsi?: WSIViewport;
    };

    anyWindow.map = rendering?.map;
    anyWindow.viewer = rendering?.viewer;
    anyWindow.view = view;
    anyWindow.wsi = this;

    return view;
  }

  /**
   * The zoom level of the map of the microscopy viewer, as `zoom` of the view
   * state: one level more shows the slide twice as large, and 0 is the
   * coarsest level of the slide. It is not a factor
   * against the fit, as `getZoom()` of the other viewport types is. The factor
   * is `getViewFraming().zoom`: copy a zoom to a viewport of another type
   * through the framing.
   */
  getZoom(): number {
    return this.getView()?.getZoom?.() ?? this.viewState.zoom ?? 1;
  }

  /**
   * Sets the zoom level of the map, the one that `getZoom()` gives, about a
   * canvas point when one is given, else about the centre of the canvas. For
   * a factor against the fit use `setViewFraming({ zoom })`.
   */
  setZoom(zoom: number, canvasPoint?: Point2): void {
    const resolvedView = this.getResolvedView();

    if (resolvedView) {
      this.applyResolvedViewState(
        resolvedView.withZoom(zoom, canvasPoint).state.viewState
      );
      return;
    }

    this.setViewState({ zoom });
  }

  /**
   * The pan of the view in canvas pixels on the screen, as on the other
   * viewport types: where the centre of the slide shows, less the centre of
   * the canvas, at any zoom and rotation. It is `pan * zoom` of
   * `getViewFraming()`, whose zoom is the factor against the fit and not the
   * zoom level of `getZoom()`. `[0, 0]` when the centre of the slide is at the
   * centre of the canvas, and before a slide is mounted.
   *
   * @returns The pan in canvas pixels.
   */
  getPan(): Point2 {
    const { pan, zoom = 1 } =
      this.getViewFraming({ pan: true, zoom: true }) ?? {};

    return pan ? [pan[0] * zoom, pan[1] * zoom] : [0, 0];
  }

  /**
   * Moves the slide so that `getPan` gives this pan, as one write of the view
   * state of `viewportProjection.withFraming(viewport, { pan })` with the
   * pan divided by the zoom of the framing: it renders and fires
   * CAMERA_MODIFIED. A canvas delta added to `getPan` moves the slide by that
   * delta on the screen, also when it is turned. The zoom and the rotation
   * stay. It does nothing before a slide is mounted.
   *
   * @param pan - The pan in canvas pixels on the screen.
   */
  setPan(pan: Point2): void {
    if (!this.getResolvedView()) {
      return;
    }

    const zoom = this.getViewFraming({ zoom: true })?.zoom ?? 1;
    const viewState = viewportProjection.withFraming<WSIViewState>(this, {
      pan: [pan[0] / zoom, pan[1] / zoom],
    });

    if (viewState) {
      this.setViewState(viewState);
    }
  }

  getImageIds(): string[] {
    const imageId = this.getCurrentImageId();

    return imageId ? [imageId] : [];
  }

  getViewReferenceId(_specifier: ViewReferenceSpecifier = {}): string {
    return `imageId:${this.getCurrentImageId()}`;
  }

  getCurrentImageIdIndex(): number {
    return 0;
  }

  /**
   * Applies a resolved WSI view state through the canonical mutation path.
   */
  private applyResolvedViewState(nextViewState: WSIViewState): void {
    this.setViewState(nextViewState);
  }

  render(): void {
    if (this.isDestroyed) {
      return;
    }

    this.renderBindings();
  }

  public override destroy(): void {
    if (this.isDestroyed) {
      return;
    }

    const rendering = this.getWSIRendering();
    const map = rendering?.map;
    const viewer = rendering?.viewer;
    const view = map?.getView?.();

    super.destroy();
    this.clearGlobalDebugRefs({ map, viewer, view });
  }

  customRenderViewportToCanvas(): void {
    this.render();
  }

  /**
   * The rendering engine calls this after its pass, in which a whole slide
   * viewport only asks the map to draw (`customRenderViewportToCanvas`): the
   * map draws in a frame of its own and loads the tiles of the view after it.
   * So the pass does not make the viewport rendered; the map does, when it
   * has drawn the tiles of its view (`markMapComplete`).
   */
  setRendered(): void {}

  /**
   * The map has drawn the tiles of its view at the current resolution (its
   * `rendercomplete`): the viewport is rendered, and keeps the canvas size of
   * its framing, as the rendering engine marks the other families after it
   * drew them. It runs again each time the map completes a draw, after the
   * tiles of a new view arrive; `IMAGE_RENDERED` fires for every frame of the
   * map (`postrender`), also while tiles still load.
   *
   * @param hasPicture - False when frames were asked for and none has come:
   * the load of the slide failed, and the viewport shows nothing.
   */
  private markMapComplete(hasPicture: boolean): void {
    this.viewportStatus = hasPicture
      ? ViewportStatus.NEEDS_RENDER
      : ViewportStatus.LOAD_FAILED;
    super.setRendered();
  }

  /**
   * The reference context of the slide. The focal point and the normal
   * `[0, 0, 1]` of the legacy camera let a reference saved on a legacy WSI
   * viewport, which carries a view plane normal and a plane restriction,
   * show here.
   */
  protected getReferenceViewContexts(): ViewReferenceContext[] {
    const binding = this.getCurrentBinding();
    const data = this.getWSIData();

    if (!binding || !data) {
      return super.getReferenceViewContexts();
    }

    const camera = this.getResolvedView()?.toICamera();

    return [
      {
        cameraFocalPoint: camera?.focalPoint,
        viewPlaneNormal: camera?.viewPlaneNormal,
        displaySetId: binding.data.id,
        displaySetIds: [binding.data.id],
        frameOfReferenceUID: data.frameOfReferenceUID ?? undefined,
        imageIds: data.imageIds,
        imageURIs: Array.from(data.imageURISet),
        allowAnyImageReference: true,
        currentImageIdIndex: 0,
      },
    ];
  }

  /**
   * Fires CAMERA_MODIFIED when the map shows another view than the last event
   * told of. The microscopy viewer moves its map by itself: with its own wheel
   * and pinch zoom, its box zoom and rotation, a drag in the overview, and
   * when it gets another size. The viewport asks at each frame of the map, so
   * a linked viewport follows such a move as it follows a tool, with one event
   * for each frame that shows another view and none for the others. The view
   * that a slide opens with is no move. A map without a size, as in a hidden
   * element, shows no view.
   */
  private tellMapView(): void {
    const { toldView } = this;
    const now = this.readMapView();

    if (!now?.size) {
      return;
    }

    if (toldView?.map !== now.map) {
      this.toldView = { ...now, camera: this.getCameraForEvent() };
      return;
    }

    const isResized = !isSameList(toldView.size, now.size);

    if (isResized || !isSameList(toldView.pose, now.pose)) {
      this.triggerCameraModifiedEvent(
        toldView.camera,
        isResized ? 'resize' : 'view'
      );
    }
  }

  /** The view of the map now, and its size when it has one. */
  private readMapView(): Omit<ToldMapView, 'camera'> | undefined {
    const view = this.getView();
    const map = this.getWSIRendering()?.map;

    if (!view || !map) {
      return;
    }

    // A map that does not tell its size counts as one that keeps it.
    const [width, height] = (map.getSize ? map.getSize() : [1, 1]) ?? [];

    return {
      map,
      pose: [...view.getCenter(), view.getResolution(), view.getRotation()],
      size: width && height ? [width, height] : undefined,
    };
  }

  /**
   * Keeps the view that the event tells of, so that no frame tells it again.
   * The map has not drawn that view yet: the viewport is rendered again once
   * its tiles are there (`markMapComplete`).
   */
  protected override triggerCameraModifiedEvent(
    previousCamera: ICamera,
    cause?: EventTypes.CameraModifiedCause
  ): void {
    const now = this.readMapView();

    if (now) {
      this.toldView = {
        ...now,
        size: now.size ?? this.toldView?.size,
        camera: this.getCameraForEvent(),
      };
      this.setNeedsRender();
    }

    super.triggerCameraModifiedEvent(previousCamera, cause);
  }

  /** Keeps the view state of the map as the one of the viewport. */
  private syncCameraFromView(): void {
    this.viewState = this.getViewState();
  }

  /**
   * The view state that the map shows. The rotation is the one of the map less
   * the rotation of the slide, in degrees.
   */
  private readViewState(view: WSIMapViewLike): WSIViewState {
    const centerIndex = view.getCenter();

    return this.normalizeViewState({
      ...this.viewState,
      zoom: view.getZoom(),
      rotation:
        ((view.getRotation() - (this.getWSIRendering()?.slideRotation ?? 0)) *
          180) /
        Math.PI,
      resolution: view.getResolution(),
      centerIndex: centerIndex ? [centerIndex[0], centerIndex[1]] : undefined,
    });
  }

  protected getWSIData(): WSIPayload | undefined {
    const binding = this.getCurrentBinding();

    if (!binding || !isWSIPayload(binding.data)) {
      return;
    }

    return binding.data;
  }

  private getWSIRendering(): WSIRendering | undefined {
    const binding = this.getCurrentBinding();

    if (!binding || !isWSIRendering(binding.rendering)) {
      return;
    }

    return binding.rendering;
  }

  private clearGlobalDebugRefs(args: {
    map?: WSIMapLike;
    viewer?: WSIViewerLike;
    view?: WSIMapViewLike;
  }): void {
    if (typeof window === 'undefined') {
      return;
    }

    const anyWindow = window as Window & {
      map?: WSIMapLike;
      viewer?: WSIViewerLike;
      view?: WSIMapViewLike;
      wsi?: WSIViewport;
    };

    if (anyWindow.wsi !== this) {
      return;
    }

    if (args.map && anyWindow.map === args.map) {
      delete anyWindow.map;
    }

    if (args.viewer && anyWindow.viewer === args.viewer) {
      delete anyWindow.viewer;
    }

    if (args.view && anyWindow.view === args.view) {
      delete anyWindow.view;
    }

    delete anyWindow.wsi;
  }
}

function isSameList(a: number[] = [], b: number[] = []): boolean {
  return a.length === b.length && a.every((value, at) => value === b[at]);
}

function isWSIPayload(data: LoadedData): data is LoadedData<WSIPayload> {
  if (typeof data !== 'object' || data === null || data.type !== 'wsi') {
    return false;
  }

  const payload = data as Record<string, unknown>;

  return (
    Array.isArray(payload.imageIds) &&
    typeof payload.client === 'object' &&
    payload.client !== null &&
    typeof payload.metadata === 'object' &&
    payload.metadata !== null &&
    typeof payload.frameOfReferenceUID !== 'undefined' &&
    payload.imageURISet instanceof Set
  );
}

function isWSIRendering(rendering: {
  renderMode: string;
}): rendering is WSIRendering {
  return rendering.renderMode === 'wsi2d';
}
