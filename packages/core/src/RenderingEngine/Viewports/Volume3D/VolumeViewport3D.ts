import {
  CONTENT_MODE_MEMBER,
  type ViewportContentMode,
} from '../../../internal/viewportContentMode';
import { watchCanvas } from '../../helpers/canvasRecovery';
import { Events, ViewportType } from '../../../enums';
import type {
  ActorEntry,
  VOILUTState,
  ICamera,
  IDynamicImageVolume,
  IImageData,
  Point2,
  ResetCameraOptions,
  ViewReference,
  ViewReferenceSpecifier,
} from '../../../types';
import { coreLog } from '../../../utilities/logger';
import validateDimensionGroup from '../../../utilities/validateDimensionGroup';
import renderingEngineCache from '../../renderingEngineCache';
import { createSharpeningSmoothingRenderPasses } from '../../renderPasses';
import type { ViewportDataBinding } from '../ViewportArchitectureTypes';
import BaseViewport from '../BaseViewport';
import eventTarget from '../../../eventTarget';
import {
  getShownVolume,
  notifyDimensionGroup,
  getOwnDimensionGroupNumber,
} from '../volumeDimensionGroup';
import { getVolumeScalarRange } from '../scalarRange';
import { viewportProjection } from '../viewportProjection';
import { noteMarkerLayout } from '../../helpers/orientationMarkerPlace';
import { disableViewportWidgets } from '../viewportWidgets';
import type { ViewReferenceContext } from '../viewReferenceCompatibility';
import { DefaultVolume3DDataProvider } from './DefaultVolume3DDataProvider';
import {
  getActorEntries,
  getBindingFrameOfReferenceUID,
  getMountOptions,
  getShownVolumeIds,
  getVolumePayload,
  getVolumeRendering,
  isSegmentationBinding,
  readShownVolumes,
  sourceFirst,
  type ShownVolume,
} from './volume3DBindings';
import {
  isRemovedVolume,
  getVolume3DLoadOptions,
  overlayDescriptor,
  type Volume3DLoad,
} from './volume3DDisplaySet';
import { createVolume3DRenderPathResolver } from './Volume3DRenderPathResolver';
import Volume3DResolvedView from './Volume3DResolvedView';
import {
  forgetVolume3DAppearance,
  readVolume3DVOILUTState,
} from './applyVolume3DAppearance';
import applyVolume3DCamera, { readVolume3DCamera } from './applyVolume3DCamera';
import {
  VOLUME3D_PROJECTION_ID,
  type Volume3DProjectionFraming,
} from './Volume3DProjectionTypes';
import {
  isSameVolume3DView,
  withPositionOfDirection,
} from './volume3DProjectionCamera';
import {
  getVolume3DProjectionFit,
  setVolume3DZeroRotationViewUp,
} from './volume3DProjectionSnapshot';
import {
  getReferencedDimensionGroup,
  getViewReferenceCamera,
  getVolume3DReferenceContexts,
  getVolume3DViewReference,
} from './volume3DViewReference';
import {
  getVolume3DFitContent,
  resetVolume3DCamera,
  turnToOrientationOption,
  type Volume3DFitContent,
} from './volume3DFitCamera';
import type {
  Volume3DCamera,
  Volume3DDisplaySetAppearance,
  Volume3DDisplaySetDescriptor,
  Volume3DMountOptions,
  Volume3DViewportRenderContext,
  ViewportWidget,
  VolumeViewport3DInput,
} from './VolumeViewport3DTypes';

const log = coreLog.getLogger('RenderingEngine', 'VolumeViewport3D');

class VolumeViewport3D extends BaseViewport<
  Volume3DCamera,
  Volume3DDisplaySetAppearance,
  Volume3DViewportRenderContext,
  Volume3DProjectionFraming
> {
  readonly type = ViewportType.VOLUME_3D;
  readonly renderingEngineId: string;
  readonly canvas: HTMLCanvasElement;
  private readonly stopWatchingCanvas: () => void;
  /** The x offset of the viewport in the offscreen canvas of a tiled engine. */
  sx: number;
  /** The y offset of the viewport in the offscreen canvas of a tiled engine. */
  sy: number;
  sWidth: number;
  sHeight: number;
  suppressEvents = false;

  protected renderContext: Volume3DViewportRenderContext;

  /**
   * The id of the volume that a mount of this class made the source. A volume
   * that a class of the application binds itself (`bindDisplaySet`) does not
   * become the display set that the viewport is about.
   */
  private primaryDisplaySetId?: string;
  /**
   * The number of the newest `setDisplaySets` call. An older call that is
   * still loading stops after its load and leaves the viewport to the newer
   * one, also where a class of the application overrides
   * `startSetDisplaySets`.
   */
  private setDataRequestId = 0;
  /**
   * The commit of a `setDisplaySets` call while it runs: the removal of the
   * shown display sets and the mount of the new ones. A newer call does not
   * stop it; it waits for its end before it removes anything.
   */
  private mountCommit?: Promise<void>;
  /** The widgets that tools keep on the viewport, by id. */
  protected readonly widgets = new Map<string, ViewportWidget>();

  static get useCustomRenderingPipeline(): boolean {
    return false;
  }

  getUseCustomRenderingPipeline(): boolean {
    return false;
  }

  constructor(args: VolumeViewport3DInput) {
    super(args);
    this.renderingEngineId = args.renderingEngineId;
    this.canvas = args.canvas;
    this.stopWatchingCanvas = watchCanvas(this.canvas, () => this.render());
    // The 3D viewport renders VTK directly to this on-screen canvas (it has no CPU
    // canvas like PlanarViewport). When the same element previously hosted a CPU
    // PlanarViewport, that viewport hid this shared canvas (display:none) in favor of
    // its cpuCanvas; ensure it is visible again so the volume rendering is shown.
    this.canvas.style.display = '';
    this.sx = args.sx;
    this.sy = args.sy;
    this.sWidth = args.sWidth;
    this.sHeight = args.sHeight;
    this.suppressEvents = Boolean(this.defaultOptions.suppressEvents);
    this.element.style.position = this.element.style.position || 'relative';
    this.element.style.overflow = 'hidden';
    this.element.style.background = this.element.style.background || '#000';
    this.dataProvider = args.dataProvider || new DefaultVolume3DDataProvider();
    this.renderPathResolver =
      args.renderPathResolver || createVolume3DRenderPathResolver();

    const renderingEngine = renderingEngineCache.get(this.renderingEngineId);
    const renderer = renderingEngine?.getRenderer(this.id);

    if (!renderer) {
      throw new Error(
        '[VolumeViewport3D] No renderer available. Ensure WebGL is supported and the rendering engine has been properly initialized.'
      );
    }

    renderer
      .getActiveCamera()
      .setParallelProjection(this.defaultOptions.parallelProjection ?? true);

    this.renderContext = {
      viewportId: this.id,
      renderingEngineId: this.renderingEngineId,
      type: '3d',
      viewport: {
        element: this.element,
        options: {
          orientation: this.defaultOptions.orientation,
          parallelProjection: this.defaultOptions.parallelProjection,
        },
        renderedSize:
          this.sWidth > 0 && this.sHeight > 0
            ? { width: this.sWidth, height: this.sHeight }
            : undefined,
      },
      display: {
        requestRender: () => {
          this.requestRenderingEngineRender();
        },
      },
      vtk: {
        canvas: this.canvas,
        renderer,
      },
    };
    this.viewState = {
      parallelProjection: this.defaultOptions.parallelProjection ?? true,
    } as Volume3DCamera;
    turnToOrientationOption(this.renderContext, this);
    eventTarget.addEventListener(
      Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
      this.onVolumeDimensionGroupChanged
    );

    this.element.setAttribute('data-viewport-uid', this.id);
    this.element.setAttribute(
      'data-rendering-engine-uid',
      this.renderingEngineId
    );
  }

  /** The 3D family can show reduced volume data (GENVIEW-FIDELITY-8). */
  override canReportFidelity(): boolean {
    return true;
  }

  /** A 3D view: a rotation can bring any axis into the view plane. */
  protected override isFidelityView3D(): boolean {
    return true;
  }

  /**
   * The content mode of the 3D family, for the library itself: `volume3d`
   * for a mounted volume, `geometry3d` when the source is a surface, `empty`
   * with no source.
   */
  [CONTENT_MODE_MEMBER](): ViewportContentMode {
    const binding = this.getSourceBinding();

    if (!binding) {
      return 'empty';
    }

    return binding.rendering.renderMode === 'vtkGeometry3d'
      ? 'geometry3d'
      : 'volume3d';
  }

  /**
   * Replaces all mounted 3D display sets with the provided ones. The first
   * entry is mounted as the source binding; subsequent entries default to the
   * overlay role unless they specify one explicitly.
   *
   * The data of every entry is loaded, and its render path found, before the
   * shown display sets go, so an entry without data, or with data that no
   * render path draws (a contour), rejects and leaves the shown scene as it
   * was, as the legacy `setVolumes` did for a volume that was not in the
   * cache. A volume that the cache removed after its load rejects in the
   * same way. The mount then takes that data and the render mode it was
   * loaded for, so each display set loads once, and the actor of a volume
   * draws the volume that was loaded.
   *
   * A newer call stops an older one while the older one loads, and the
   * older one fires nothing. Once a call has loaded, its commit (the removal
   * of the shown display sets and the mounts) runs to its end and the call
   * fires DISPLAY_SETS_CHANGED, and a newer call waits for it before it
   * removes anything, as on the planar viewport. So a listener of an event
   * of the commit, as DISPLAY_SET_APPEARANCE_CHANGED, that starts a call
   * that rejects leaves the complete new scene.
   *
   * Before DISPLAY_SETS_CHANGED the call fires one CAMERA_MODIFIED when the
   * fit of the mount changed the camera on display, and at the first mount
   * (`triggerMountCameraEvent`).
   *
   * @param entries - Display sets to mount, each with its own mount options.
   */
  async setDisplaySets(
    ...entries: Array<{
      displaySetId: string;
      options?: Volume3DMountOptions;
    }>
  ): Promise<void> {
    const requestId = ++this.setDataRequestId;
    const isSuperseded = this.startSetDisplaySets();
    const isStale = () => requestId !== this.setDataRequestId || isSuperseded();
    const loads: Volume3DLoad[] = [];

    for (const { displaySetId, options = {} } of entries) {
      const loadOptions = getVolume3DLoadOptions(displaySetId, {
        descriptor: overlayDescriptor(displaySetId, options),
        volumeId: options.volumeId,
      });
      const data = await this.dataProvider
        .load(displaySetId, loadOptions)
        .catch((error) => {
          // Nobody waits for the data of a call that a newer one or a destroy
          // stopped, as when the study left the cache with its viewport.
          if (!isStale()) {
            throw error;
          }
        });

      if (!data || isStale()) {
        return;
      }

      const { renderMode } = loadOptions;

      this.renderPathResolver.resolve(this.type, data, { renderMode });
      loads.push({ data, renderMode });
    }

    if (this.mountCommit) {
      await this.mountCommit.catch(() => undefined);

      if (isStale()) {
        return;
      }
    }

    const removedIndex = loads.findIndex(isRemovedVolume);

    if (removedIndex !== -1) {
      throw new Error(
        `[VolumeViewport3D] The volume of ${entries[removedIndex].displaySetId} left the cache while setDisplaySets loaded`
      );
    }

    const shownCamera = this.getShownCamera();
    const commit = this.commitDisplaySets(entries, loads);

    this.mountCommit = commit;

    try {
      await commit;
    } finally {
      if (this.mountCommit === commit) {
        this.mountCommit = undefined;
      }
    }

    this.triggerMountCameraEvent(shownCamera);
    this.triggerDisplaySetsChanged(
      entries.map(({ displaySetId }) => displaySetId)
    );
  }

  /**
   * The commit of `setDisplaySets`: removes the shown display sets and
   * mounts the new ones with the data and the render modes that the call
   * loaded. A newer call does not stop it.
   */
  private async commitDisplaySets(
    entries: Array<{
      displaySetId: string;
      options?: Volume3DMountOptions;
    }>,
    loads: Volume3DLoad[]
  ): Promise<void> {
    this.removeAllData();

    for (const [index, { displaySetId, options = {} }] of entries.entries()) {
      await this.mountDisplaySet(
        displaySetId,
        {
          ...options,
          role: options.role ?? (index === 0 ? 'source' : 'overlay'),
        },
        { load: loads[index] }
      );
    }
  }

  /**
   * Adds a single 3D display set and selects the effective 3D render mode,
   * then fires DISPLAY_SETS_CHANGED, for an overlay as well as for the
   * source.
   *
   * The first display set of a viewport that shows nothing fits the camera
   * in the orientation of the options, and without a `role` it is the
   * source (the base rule, `resolveAddRole`). A camera that was written while
   * the viewport showed nothing, as a reset on a resize does, is not applied
   * over that fit; its projection stays. The legacy 3D viewport reset its
   * camera at `setVolumes` in the same way. The calls take effect in call
   * order: an add made while a `setDisplaySets` or another add is pending
   * waits for it, and a `setDisplaySets` that starts later ends it
   * (`queueAddDisplaySet`).
   *
   * @param displaySetId - Logical display set id to add.
   * @param options - The mount options of the display set.
   */
  async addDisplaySet(
    displaySetId: string,
    options: Volume3DMountOptions = {}
  ): Promise<void> {
    const descriptor = overlayDescriptor(displaySetId, options);
    return this.queueAddDisplaySet(displaySetId, async (isSuperseded) => {
      if (descriptor && this.bindings.get(displaySetId)?.role === 'source') {
        throw new Error(
          'A segmentation overlay cannot replace the source display set'
        );
      }
      const shownCamera = this.getShownCamera();
      const mounted = await this.mountDisplaySet(
        displaySetId,
        {
          ...options,
          role: this.resolveAddRole(displaySetId, options.role),
        },
        { descriptor, isSuperseded }
      );

      if (mounted) {
        this.triggerMountCameraEvent(shownCamera);
        this.triggerDisplaySetsChanged([displaySetId]);
      }
    });
  }

  /**
   * The camera of the view that the viewport shows, or undefined when it
   * shows no display set: what a mount compares the camera it opens with
   * against.
   */
  private getShownCamera(): ICamera | undefined {
    return this.bindings.size ? this.getCameraForEvent() : undefined;
  }

  /**
   * Fires the CAMERA_MODIFIED of a mount as a planar mount fires it: once
   * for the call, after the display sets are bound and before
   * DISPLAY_SETS_CHANGED, with the camera that the view opens with as its
   * camera and as its previous camera, and with the cause `'mount'`, by which
   * a synchronizer gives the pane the view of its group. It fires at the
   * first mount of the viewport, and at a later mount whose fit changed the
   * camera on display (other data, or a camera moved since the last fit); a
   * mount that leaves the camera as it was (the same data again, an overlay)
   * fires none.
   *
   * @param shownCamera - The camera before the mount, undefined when the
   *   viewport showed nothing.
   */
  private triggerMountCameraEvent(shownCamera: ICamera | undefined): void {
    if (!this.bindings.size) {
      return;
    }

    const camera = this.getCameraForEvent();

    if (shownCamera && isSameVolume3DView(shownCamera, camera)) {
      return;
    }

    this.triggerCameraModifiedEvent(camera, 'mount');
  }

  /**
   * The display sets that the viewport shows, in mount order, each with the
   * options of its mount, resolved: the role that it has now and, for a
   * volume, the id of the volume that it shows (the volume of the mount
   * option, else of the registration, else the default id of its images).
   * `appearance` is not among them: it was applied once, at the mount, and
   * `getDisplaySetAppearance(displaySetId)` gives the look.
   * `other.setDisplaySets(...viewport.getDisplaySets())` on another 3D
   * viewport therefore shows the same layers of the same data, and loads no
   * volume a second time.
   */
  override getDisplaySets(options?: { includeSegmentations?: boolean }): Array<{
    displaySetId: string;
    options: Volume3DMountOptions;
  }> {
    return this.displaySetBindings(options).map(([displaySetId, binding]) => ({
      displaySetId,
      options: getMountOptions(
        binding,
        getVolumeRendering(this.getBinding(displaySetId))?.imageVolume.volumeId
      ),
    }));
  }

  /**
   * Mounts one 3D display set, as `addDisplaySet` describes, without an
   * event. It takes the data that `setDisplaySets` loaded (`load`), and loads
   * it without one. Gives whether the display set was bound.
   */
  private async mountDisplaySet(
    displaySetId: string,
    volumeOptions: Volume3DMountOptions,
    {
      descriptor,
      isSuperseded,
      load,
    }: {
      descriptor?: Volume3DDisplaySetDescriptor;
      isSuperseded?: () => boolean;
      load?: Volume3DLoad;
    }
  ): Promise<boolean> {
    if (this.isDestroyed) {
      throw new Error('Viewport has been destroyed');
    }

    const showedNothing = !this.bindings.size;

    // A segmentation may be the first geometry in a 3D pane. Its mesh
    // was selected for the pane's phase. Mounting it must keep that phase.
    if (showedNothing && !volumeOptions.segmentationOverlay) {
      this.viewState = {
        parallelProjection: this.viewState.parallelProjection,
      } as Volume3DCamera;
    }

    const { role, volumeId } = volumeOptions;
    const loadOptions =
      load ??
      getVolume3DLoadOptions(displaySetId, { descriptor, role, volumeId });
    const { renderMode } = loadOptions;
    // A conditional and not `??`, see noAwaitInNullishCoalescing.jest.js.
    const data = load?.data
      ? load.data
      : await this.dataProvider.load(displaySetId, loadOptions);

    if (isSuperseded?.() || this.isDestroyed) return false;
    const restoreAppearance = this.stageMountedAppearance(
      displaySetId,
      { visible: true, opacity: 1 },
      volumeOptions.appearance
    );
    let added = false;

    try {
      added = await this.addLoadedData(
        displaySetId,
        data,
        { renderMode, role },
        isSuperseded
      );
    } finally {
      if (!added) {
        restoreAppearance();
      }
    }

    if (!added) {
      return false;
    }

    if (renderMode === 'vtkVolume3d' && role === 'source') {
      this.primaryDisplaySetId = displaySetId;
    }

    this.viewState = this.getViewState();

    if (showedNothing && this.viewState.viewUp) {
      setVolume3DZeroRotationViewUp(
        this,
        this.viewState.viewUp,
        this.viewState.viewPlaneNormal
      );
    }

    this.applyMountedAppearance(displaySetId);

    return true;
  }

  /**
   * The image ids of a volume that the viewport shows: of the volume asked
   * for, else of the current volume. Empty when it shows no such volume.
   *
   * @param volumeId - The volume; the current volume when not given.
   * @returns The image ids of the volume.
   */
  getImageIds(volumeId?: string): string[] {
    const data = getVolumePayload(this.getVolumeBinding(volumeId));

    return data
      ? (getShownVolume(data.imageVolume, this.viewState).imageIds ??
          data.imageIds)
      : [];
  }

  /**
   * Returns the underlying VTK renderer for direct integration points.
   *
   * @returns The VTK renderer used by this viewport.
   */
  getRenderer() {
    return this.renderContext.vtk.renderer;
  }

  /**
   * Returns the viewport canvas element.
   *
   * @returns The canvas owned by this viewport.
   */
  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  /**
   * Keeps a widget of a tool under an id: the OrientationMarkerTool keeps its
   * vtk.js orientation marker widget here. The rendering engine draws the
   * renderer of each widget with the viewport.
   *
   * @param widgetId - The id of the widget, the tool name for a tool.
   * @param widget - The widget.
   */
  addWidget(widgetId: string, widget: ViewportWidget): void {
    this.widgets.set(widgetId, widget);
    noteMarkerLayout(widget);
  }

  /** Every widget that the viewport keeps. The rendering engine reads it. */
  getWidgets(): ViewportWidget[] {
    return Array.from(this.widgets.values());
  }

  /**
   * Disables every widget and takes the actor of a widget out of its
   * renderer. The rendering engine calls it when it disables the viewport.
   */
  override removeWidgets(): void {
    disableViewportWidgets(this.widgets.values());
  }

  /**
   * Returns the active VTK camera instance.
   *
   * @returns The active VTK camera object.
   */
  getVtkActiveCamera() {
    return this.getRenderer().getActiveCamera();
  }

  /**
   * Returns the current 3D camera state in the compatibility camera shape.
   *
   * @returns The current 3D camera state.
   */
  getViewState(): Volume3DCamera & ICamera {
    return this.getRuntimeCamera();
  }

  /**
   * Writes a patch of the camera, renders, and fires CAMERA_MODIFIED.
   *
   * Every write fits the clipping range to the bounds of every visible prop
   * of the renderer, as the legacy 3D viewport did at each `setCamera`: what
   * the viewport shows, and a prop that a tool or the application added, stay
   * in view when the camera moves or changes its projection. A
   * `clippingRange` of the patch, as the camera read before a zoom or a pan
   * gives it, is not applied.
   *
   * A `viewPlaneNormal` without a `position` turns the camera about its focal
   * point and keeps its distance, so the content stays in view.
   *
   * @param viewStatePatch - The camera fields to change.
   * @throws RangeError if the mounted dynamic volume has no such dimension group.
   */
  setViewState(viewStatePatch: Partial<Volume3DCamera>): void {
    if (this.isDestroyed) {
      return;
    }

    // Check the phase before applying any camera fields. A geometry-only
    // pane can still pin a phase for its surfaces without an image volume.
    if (viewStatePatch.dimensionGroupNumber !== undefined) {
      const volume = this.getMountedDynamicVolume();
      if (volume) {
        validateDimensionGroup(
          viewStatePatch.dimensionGroupNumber,
          volume.numDimensionGroups
        );
      }
    }

    const previousCamera = this.getCameraForEvent();
    const previous = this.viewState.dimensionGroupNumber;
    applyVolume3DCamera(
      this.renderContext,
      withPositionOfDirection(this.getRuntimeCamera(), viewStatePatch)
    );
    this.viewState = this.getRuntimeCamera();
    if ('dimensionGroupNumber' in viewStatePatch) {
      this.viewState.dimensionGroupNumber = viewStatePatch.dimensionGroupNumber;
    }
    this.modified(previousCamera);
    if (previous !== this.viewState.dimensionGroupNumber) {
      this.notifyGroup();
    }
  }

  private readonly onVolumeDimensionGroupChanged = (evt: Event) => {
    const id = (evt as CustomEvent<{ volumeId?: string }>).detail?.volumeId;
    if (id) this.notifyGroup(id);
  };

  /** Prefer the source, then the first dynamic overlay, as in a planar fusion. */
  private getMountedDynamicVolume(
    id?: string
  ): IDynamicImageVolume | undefined {
    for (const volumeId of this.getVolumeIds()) {
      if (id && id !== volumeId) continue;
      const volume = getVolumeRendering(
        this.getBinding(this.getDisplaySetIdForVolumeId(volumeId))
      )?.imageVolume;
      if (volume?.isDynamicVolume?.()) return volume as IDynamicImageVolume;
    }
  }

  private notifyGroup(changedVolumeId?: string) {
    if (this.isDestroyed || this.suppressEvents) return;
    const volume = this.getMountedDynamicVolume(changedVolumeId);
    if (
      !volume ||
      (changedVolumeId && getOwnDimensionGroupNumber(this.viewState, volume))
    )
      return;
    notifyDimensionGroup(this, volume, this.viewState);
    if (changedVolumeId) this.render();
  }

  /**
   * The zoom of the view, the `zoom` that `viewportProjection.getFraming`
   * gives: 1 for the fit that `resetViewState` gives for the view plane
   * normal of the camera now at rotation 0, 2 when the picture is twice as
   * large. The fit is computed at each read, so the zoom changes when the
   * camera turns to look from a side where the content has another extent; a
   * turn about the view axis keeps it. With a perspective camera it is the
   * size of what lies at the focal point. 1 when the viewport shows nothing
   * to fit.
   *
   * @returns The zoom against the fit.
   */
  getZoom(): number {
    return this.getProjectionFraming()?.zoom ?? 1;
  }

  /**
   * Sets the zoom, as one write of the view state of
   * `viewportProjection.withFraming(viewport, { zoom })`: it renders and
   * fires CAMERA_MODIFIED. A parallel camera gets the parallel scale of the
   * zoom. A perspective camera moves along its view plane normal and keeps
   * its view angle.
   *
   * Without a canvas point the focal point stays, so the picture grows about
   * the centre of the canvas. With one, the world point that shows under it
   * in the plane of the focal point stays under it, as `anchorCanvas` of the
   * projection service does, and the pan changes with it. A viewport that
   * shows nothing to fit keeps its camera.
   *
   * @param zoom - The zoom against the fit, 1 for the fit.
   * @param canvasPoint - The canvas point that the picture stays under.
   */
  setZoom(zoom: number, canvasPoint?: Point2): void {
    this.applyProjectionFraming({ zoom }, canvasPoint);
  }

  /**
   * The pan of the view in canvas pixels on the screen, as on the planar
   * viewport: `[0, 0]` for the fit of the direction of the camera now, and
   * how far the centre of that fit shows from the centre of the canvas after
   * that, at any zoom. It is `pan * zoom` of the framing of
   * `viewportProjection`. `[0, 0]` when the viewport shows nothing to fit.
   *
   * @returns The pan in canvas pixels.
   */
  getPan(): Point2 {
    const { zoom, pan } = this.getProjectionFraming() ?? {};

    return zoom && pan ? [pan[0] * zoom, pan[1] * zoom] : [0, 0];
  }

  /**
   * Moves the picture so that `getPan` gives this pan, as one write of the
   * view state of `viewportProjection.withFraming(viewport, { pan })`
   * with the pan divided by the zoom: it renders and fires CAMERA_MODIFIED.
   * A canvas delta added to `getPan` moves the picture by that delta on the
   * screen. The focal point and the position move in the plane of the view,
   * and the zoom stays. A viewport that shows nothing to fit keeps its
   * camera.
   *
   * @param pan - The pan in canvas pixels on the screen.
   */
  setPan(pan: Point2): void {
    const zoom = this.getZoom();

    this.applyProjectionFraming({
      pan: [pan[0] / zoom, pan[1] / zoom],
    });
  }

  /**
   * The rotation of the view in degrees, from 0 up to 360: the `rotation` that
   * `getViewFraming()` gives. It is the angle about the view plane normal from
   * the view up of the orientation of the viewport, or of the first mount when
   * the options name no orientation. `setViewFraming({ rotation })` sets it.
   * An orbit to another direction is no rotation: the camera of
   * `getViewState()` has the direction.
   *
   * @returns The rotation in degrees.
   */
  getRotation(): number {
    return this.getProjectionFraming()?.rotation ?? 0;
  }

  /** The framing that the projection service gives for this viewport. */
  private getProjectionFraming(): Volume3DProjectionFraming | undefined {
    return viewportProjection.getFraming(this, {
      kind: VOLUME3D_PROJECTION_ID,
    });
  }

  /**
   * Writes the view state that the projection service gives for a zoom or a
   * pan against the fit.
   *
   * @param framing - The zoom, or the pan in canvas pixels at zoom 1.
   * @param anchorCanvas - The canvas point that a zoom keeps.
   */
  private applyProjectionFraming(
    framing: Pick<Volume3DProjectionFraming, 'zoom' | 'pan'>,
    anchorCanvas?: Point2
  ): void {
    const viewState = viewportProjection.withFraming(
      this,
      framing,
      { kind: VOLUME3D_PROJECTION_ID },
      { anchorCanvas }
    );

    if (viewState) {
      this.setViewState(viewState);
    }
  }

  /** The camera as vtk.js has it, with the phase selected by this pane. */
  protected getRuntimeCamera(): Volume3DCamera & ICamera {
    return readVolume3DCamera(
      this.getRenderer().getActiveCamera(),
      this.viewState?.dimensionGroupNumber
    );
  }

  getResolvedView(): Volume3DResolvedView {
    return new Volume3DResolvedView({
      camera: this.getViewState(),
      canvas: this.canvas,
      frameOfReferenceUID: getBindingFrameOfReferenceUID(
        this.getCurrentBinding()
      ),
      renderer: this.getRenderer(),
      getCanvasSize: () => this.getFramingCanvasSize(),
      getFit: (direction = this.getViewState()) =>
        getVolume3DProjectionFit(
          this,
          this.renderContext,
          this.getFitContent(),
          direction
        ),
    });
  }

  getViewReference(
    viewRefSpecifier: ViewReferenceSpecifier = {}
  ): ViewReference {
    return getVolume3DViewReference(
      this.getVolumeBinding(viewRefSpecifier.volumeId),
      this.getViewState(),
      this.getFrameOfReferenceUID()
    );
  }

  /**
   * The id of a volume that the viewport shows, as the legacy viewport: the
   * `volumeId` of the specifier when the viewport shows it, else undefined;
   * without one, the current volume.
   *
   * @param specifier - A view reference specifier with a `volumeId`.
   * @returns The volume id, if the viewport shows it.
   */
  getVolumeId(specifier?: ViewReferenceSpecifier): string | undefined {
    return getVolumePayload(this.getVolumeBinding(specifier?.volumeId))
      ?.volumeId;
  }

  /**
   * Returns whether the viewport currently contains the given volume id.
   *
   * @param volumeId - Volume id to look up in the current actors.
   * @returns `true` when a matching volume actor is present.
   */
  hasVolumeId(volumeId: string): boolean {
    return this.getActors().some(
      (actorEntry) => actorEntry.referencedId === volumeId
    );
  }

  /**
   * The ids of the volumes that the viewport shows, each once: the volume of
   * the source first, then those of the overlays in mount order. A surface
   * shows no volume. The labelmap of a segmentation, an overlay whose
   * descriptor has a `reference` of kind `'segmentation'`, is left out
   * unless `includeSegmentations` is true.
   *
   * @param options - `includeSegmentations`: list the labelmap volumes too.
   * @returns The volume ids, the source first.
   */
  getVolumeIds(options: { includeSegmentations?: boolean } = {}): string[] {
    return getShownVolumeIds(
      this.getShownVolumes(),
      options.includeSegmentations
    );
  }

  /**
   * The id of the mounted display set that shows the volume of this id.
   * When two display sets show the volume, the source when it is one of
   * them, else the first in mount order. Undefined for a volume that the
   * viewport does not show.
   *
   * @param volumeId - The volume id.
   * @returns The display set id, or undefined.
   */
  getDisplaySetIdForVolumeId(volumeId: string): string | undefined {
    return sourceFirst(this.getShownVolumes()).find(
      (entry) => entry.volumeId === volumeId
    )?.displaySetId;
  }

  /**
   * The range of the values of the volume of a display set, `[min, max]`:
   * of the source when no display set is given. It is the range of the whole
   * volume as its voxel manager knows it (`voxelManager.getRange()`), the
   * same answer as a planar viewport that shows the volume gives. While the
   * volume loads it is the range of the images that have arrived; read it
   * again at `IMAGE_VOLUME_MODIFIED`. Undefined for a surface, for a display
   * set that is not mounted and before the first image of the volume has
   * arrived.
   *
   * @param displaySetId - The display set; the source when not given.
   * @returns The range, or undefined.
   */
  getScalarRange(displaySetId?: string): [number, number] | undefined {
    const rendering = getVolumeRendering(
      displaySetId ? this.getBinding(displaySetId) : this.getSourceBinding()
    );

    return (
      rendering &&
      getVolumeScalarRange(
        getShownVolume(rendering.imageVolume, this.viewState)
      )
    );
  }

  /**
   * Returns whether any actor reference id contains the given volume URI.
   *
   * @param volumeURI - Volume URI substring to test against actor references.
   * @returns `true` when a matching actor reference is present.
   */
  hasVolumeURI(volumeURI: string): boolean {
    return this.getActors().some((actorEntry) =>
      String(actorEntry.referencedId || '').includes(volumeURI)
    );
  }

  /**
   * The image data of a volume that the viewport shows: of the volume asked
   * for, else of the current display set.
   *
   * @param volumeId - The volume; the current display set when not given.
   * @returns The image data, if the render path exposes it.
   */
  getImageData(volumeId?: string): IImageData | undefined {
    return this.getVolumeBinding(volumeId)?.getImageData?.() as
      | IImageData
      | undefined;
  }

  /**
   * The actors of the display sets, in mount order. The `referencedId` of an
   * entry is the volume id of a volume and the geometry id of a geometry. A
   * prop that a tool or the application gave to the renderer is not listed.
   *
   * @returns Actor entries of the display sets.
   */
  getActors(): ActorEntry[] {
    return Array.from(this.bindings.values()).flatMap((binding) =>
      getActorEntries(binding)
    );
  }

  /**
   * Returns the default actor for tool integration and legacy compatibility.
   *
   * @returns The primary actor entry, if one is available.
   */
  getDefaultActor(): ActorEntry | undefined {
    const binding = this.getCurrentBinding();

    return (binding ? getActorEntries(binding) : this.getActors())[0];
  }

  /**
   * Fits the camera to what the viewport shows, as at the first mount and as
   * the legacy 3D viewport fits it in `resetCamera`, renders, and fires
   * CAMERA_MODIFIED and CAMERA_RESET. The content is the volume of the
   * default actor (its image cube, with the focal point on its centre voxel),
   * else every visible prop (the extent of their bounds). The extent along
   * the view up and the view right fills the canvas, the camera keeps its
   * direction and stands ten bounding radii away. `resetZoom: false` keeps
   * the parallel scale. `resetPan: false` keeps the focal point;
   * `resetToCenter: false` with `resetPan` moves the centre of the content
   * along the view plane normal onto the plane of the focal point.
   *
   * @param options - Reset options matching the legacy `resetCamera` contract.
   * @returns Always `true` for compatibility with legacy viewport contracts.
   */
  resetViewState(options: ResetCameraOptions = {}): boolean {
    const previousCamera = this.getCameraForEvent();
    resetVolume3DCamera(
      this.renderContext,
      this.getFitContent(),
      this.getViewState(),
      options
    );
    this.viewState = this.getViewState();
    if (
      options.resetDimensionGroup !== false &&
      this.viewState.dimensionGroupNumber !== undefined
    ) {
      this.viewState.dimensionGroupNumber = undefined;
      this.modified();
      this.notifyGroup();
    } else {
      this.render();
    }
    this.triggerCameraModifiedEvent(previousCamera);
    this.triggerCameraResetEvent();

    return true;
  }

  /**
   * Moves the view to a view reference, as `getViewReference` describes the
   * view. The camera turns about its focal point to the view plane normal
   * and the view up of the reference, and the focal point then moves along
   * the normal onto the plane of `cameraFocalPoint`. The zoom and the pan in
   * that plane stay, as on the next planar viewport, whose view reference
   * names a plane and not a pan. A plane restriction without a normal gives
   * the normal of its in-plane vectors, its first vector as the view up and
   * its point. A reference of another frame of reference is ignored.
   *
   * @param viewRef - The view reference to show.
   */
  setViewReference(viewRef: ViewReference): void {
    if (
      !viewRef ||
      (viewRef.FrameOfReferenceUID &&
        viewRef.FrameOfReferenceUID !== this.getFrameOfReferenceUID())
    ) {
      return;
    }

    const viewStatePatch = getViewReferenceCamera(this.getViewState(), viewRef);

    const dimensionGroupNumber = getReferencedDimensionGroup(
      viewRef,
      (volumeId) => this.getMountedDynamicVolume(volumeId)
    );

    if (dimensionGroupNumber) {
      this.setViewState({ ...viewStatePatch, dimensionGroupNumber });
    } else if (viewStatePatch) {
      this.setViewState(viewStatePatch);
    }
  }

  /** What a reset and the zoom of the framing fit. */
  private getFitContent(): Volume3DFitContent {
    return getVolume3DFitContent(
      this.getRenderer(),
      this.bindings,
      this.getDefaultActor()
    );
  }

  /**
   * The render passes of the sharpening and the smoothing of the current
   * display set, as the legacy viewport gives them: smoothing first, then
   * sharpening, each when above 0. Null when there is neither, or when a
   * pass cannot be made. The rendering engines ask for them on every render.
   *
   * @returns The render passes, or null.
   */
  getRenderPasses(): ReturnType<typeof createSharpeningSmoothingRenderPasses> {
    const binding = this.getCurrentBinding();

    try {
      return createSharpeningSmoothingRenderPasses(
        (binding && this.getDisplaySetAppearance(binding.data.id)) || {}
      );
    } catch (error) {
      log.warn('Failed to create custom render passes:', error);

      return null;
    }
  }

  /**
   * Refit the 3D view on resize while keeping the phase selected by this pane.
   *
   * @returns Always `true` for compatibility with legacy viewport contracts.
   */
  resetViewStateForResize(): boolean {
    return this.resetViewState({ resetDimensionGroup: false });
  }

  /**
   * Notifies the active render bindings of a new size. The rendering engine
   * sets `sWidth` and `sHeight`, the size that it draws the viewport at, and
   * the fit of the view follows that size from now on, as the fit of the
   * legacy viewports did, also before the canvas takes it. A resize while
   * the element has no size keeps the size of the fit and of the framing. A
   * framing written while the element had no size is set again at the new
   * size, see `setViewFraming`.
   */
  resize(): void {
    if (this.isDestroyed) {
      return;
    }

    const pending = this.takePendingViewFraming();

    if (this.sWidth > 0 && this.sHeight > 0) {
      this.renderContext.viewport.renderedSize = {
        width: this.sWidth,
        height: this.sHeight,
      };
    }

    this.resizeBindings();
    this.applyPendingViewFraming(pending);
  }

  /** The CSS size of the canvas that the viewport draws on. */
  protected override measureCanvasSize(): { width: number; height: number } {
    return {
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight,
    };
  }

  /**
   * Renders active 3D bindings or queues an engine-driven render.
   */
  render(): void {
    if (this.isDestroyed) {
      return;
    }

    if (!this.renderBindings()) {
      this.requestRenderingEngineRender();
    }
  }

  protected override onDestroy(): void {
    this.stopWatchingCanvas();
    eventTarget.removeEventListener(
      Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
      this.onVolumeDimensionGroupChanged
    );
    this.primaryDisplaySetId = undefined;
  }

  /**
   * Stores the overrides of a display set as the base class does. When an
   * override goes, by a reset or a key given as `undefined`, the transfer
   * functions of the volume are built anew from the defaults: a later
   * appearance otherwise changes only what differs from the one before, and
   * would keep the window or the colormap that the override set.
   */
  protected override setAppearanceState(
    displaySetId: string,
    props: Volume3DDisplaySetAppearance
  ): void {
    const previous = this.getAppearanceState(displaySetId) ?? {};
    const rendering = getVolumeRendering(this.getBinding(displaySetId));

    if (rendering && Object.keys(previous).some((key) => !(key in props))) {
      forgetVolume3DAppearance(rendering);
    }

    super.setAppearanceState(displaySetId, props);
  }

  /**
   * Whether a change of the appearance of a display set fires
   * `DISPLAY_SET_APPEARANCE_CHANGED`: not for a segmentation, whose look
   * the segmentation style owns.
   */
  protected override firesAppearanceEvents(displaySetId: string): boolean {
    const binding = this.getBinding(displaySetId);

    return !this.suppressEvents && !!binding && !isSegmentationBinding(binding);
  }

  /**
   * The defaults that the effective appearance shows under the overrides:
   * those of the mount, and the default window of a volume.
   */
  protected override getDefaultDisplaySetAppearance(
    displaySetId: string
  ): Partial<Volume3DDisplaySetAppearance> {
    const rendering = getVolumeRendering(this.getBinding(displaySetId));
    const defaultVOIRange = rendering?.defaultVOIRange;

    return {
      ...super.getDefaultDisplaySetAppearance(displaySetId),
      voiRange: defaultVOIRange ? { ...defaultVOIRange } : undefined,
      voiLUTFunction: rendering?.defaultVOILUTFunction,
    };
  }

  /** VOI of the current volume or of a mounted display set or volume ID. */
  getVOILUTState(id?: string): VOILUTState | undefined {
    const displaySetId =
      id && this.getBinding(id) ? id : this.getVolumeBinding(id)?.data.id;
    if (!displaySetId) {
      return;
    }
    const rendering = getVolumeRendering(this.getBinding(displaySetId));
    if (!rendering) {
      return;
    }
    return readVolume3DVOILUTState(
      rendering,
      this.getDisplaySetAppearance(displaySetId)
    );
  }

  /**
   * The binding of the volume with this id, or the current binding when no
   * id is given. Undefined when the viewport shows no such volume.
   */
  private getVolumeBinding(
    volumeId?: string
  ): ViewportDataBinding<Volume3DDisplaySetAppearance> | undefined {
    return volumeId
      ? this.getShownVolumes().find((entry) => entry.volumeId === volumeId)
          ?.binding
      : this.getCurrentBinding();
  }

  /** The volumes on display in mount order, as `getBinding` answers for them. */
  private getShownVolumes(): ShownVolume[] {
    return readShownVolumes(this.bindings, (displaySetId) =>
      this.getBinding(displaySetId)
    );
  }

  /**
   * The volume that was mounted as the source while it is still the source,
   * else the first display set: after a removal of the source, the display
   * set that became the source.
   */
  protected override getCurrentBinding() {
    const primary = this.primaryDisplaySetId
      ? this.getBinding(this.primaryDisplaySetId)
      : undefined;

    return primary?.role === 'source' ? primary : this.getFirstBinding();
  }

  protected getReferenceViewContexts(): ViewReferenceContext[] {
    return this.bindings.size
      ? getVolume3DReferenceContexts(this.bindings, this.getViewState(), () =>
          this.getFrameOfReferenceUID()
        )
      : super.getReferenceViewContexts();
  }

  private requestRenderingEngineRender(): void {
    const renderingEngine = renderingEngineCache.get(this.renderingEngineId);

    if (renderingEngine) {
      renderingEngine.renderViewport(this.id);
    }
  }
}

export default VolumeViewport3D;
