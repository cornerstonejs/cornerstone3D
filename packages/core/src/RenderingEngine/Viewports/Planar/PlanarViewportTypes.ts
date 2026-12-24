import type vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type {
  BlendModes,
  InterpolationType,
  OrientationAxis,
  RenderBackendValue,
  VOILUTFunctionType,
} from '../../../enums';
import type {
  ActorEntry,
  AppearanceColormap,
  CPUIImageData,
  IImage,
  IImageVolume,
  OrientationVectors,
  Point2,
  Point3,
  VOIRange,
} from '../../../types';
import type { ViewportInput } from '../../../types/IViewport';
import type ViewportInputOptions from '../../../types/ViewportInputOptions';
import type {
  ViewFraming,
  ViewFramingSelector,
  ViewReference,
} from '../../../types';
import type {
  BaseViewportRenderContext,
  BaseAppearanceProps,
  BindingRole,
  DataProvider,
  LoadedData,
  RenderPathResolver,
  ViewportDataReference,
} from '../ViewportArchitectureTypes';
import type { DisplaySetDescriptor } from '../../../types/DisplaySetDescriptor';
import type ICamera from '../../../types/ICamera';
import type { CameraScaleMode, ViewAnchor } from '../ViewportCameraTypes';
import type DisplayArea from '../../../types/displayArea';
import type { PlanarScaleInput } from './planarCameraScale';
import type { PlanarRenderModeId } from './planarRenderModeIds';
import type { EffectiveRenderBackend } from '../../../types/RenderBackendRegistry';

/**
 * A render mode a planar viewport can mount: the built-in modes plus any mode
 * declared by an extension backend registered via `registerRenderBackend()`
 * (the trailing `string & {}` keeps the union open without erasing the
 * built-in literals from completion).
 * @internal
 */
export type PlanarEffectiveRenderMode = PlanarRenderModeId | (string & {});
/**
 * Why a layer of a planar viewport is drawn the way it is, in one word. A
 * layer that is drawn the plain way has no reason: its images, or a plane of
 * its volume read on the CPU, drawn by WebGL.
 * - `slab`: the view is a slab read from the 3D texture of the volume: it is
 *   thicker than `rendering.planar.cpuSlab.maxThicknessMm`, or a thicker slab
 *   was drawn a moment ago and the 3D texture stays while the slab changes.
 * - `slabWork`: the view is a slab read from the 3D texture of the volume,
 *   because its work on the CPU is over
 *   `rendering.planar.cpuSlab.maxVoxelSamples`.
 * - `texture2d` or `texture3d`: the requested texture was used.
 * - `notSampled`: the CPU sampler does not take this
 *   layer (a segmentation overlay, colour data, or a volume not loaded yet).
 * - `floatFilter`: the device cannot filter the 3D texture of this layer.
 * - `textureSize`: the 3D texture is larger than the device allows, or an
 *   image of the stack is larger than its largest 2D texture, so a canvas
 *   draws.
 * - `textureReduced`: the 3D texture would be reduced (GPU settings), and the
 *   application did not ask for reduced textures.
 * - `textureFailed`: the 3D texture of this layer failed on this page.
 * - `textureBudget`: the texture memory that the application allows
 *   (`ImageVolume.setTextureBudget`) has no room for the 3D texture of this
 *   layer, also for the one of a dimension group of its own. The layer moves to
 *   the texture when there is room.
 * - `slabTooLarge`: the CPU slab cannot be made exact within the work limit,
 *   so the picture is not the slab yet.
 * - `pinned`: the application pinned the render backend.
 * - `noWebGL`: the device has no WebGL2, so a canvas draws.
 * - `contextLost`: the WebGL context was lost and did not come back, so a
 *   canvas draws.
 *
 * The names and their meaning are stable. A 6.x release can add new values, so
 * keep a default case.
 */
export type RenderPlanReason =
  | 'slab'
  | 'slabWork'
  | 'texture2d'
  | 'texture3d'
  | 'notSampled'
  | 'floatFilter'
  | 'textureSize'
  | 'textureReduced'
  | 'textureFailed'
  | 'textureBudget'
  | 'slabTooLarge'
  | 'pinned'
  | 'noWebGL'
  | 'contextLost';

/**
 * How one plane of a layer is read. The value names the method, not the
 * processor:
 * - `none`: the image itself, with no copy: a layer drawn from its images,
 *   or a volume in the plane of its images with no slab.
 * - `gather`: copied out of the images, for a plane along the voxel grid
 *   (the sagittal and the coronal plane of an axial series); a slab on such
 *   a plane, also in the plane of the images, is the maximum, minimum or
 *   mean of gathered planes.
 * - `resample`: interpolated on the CPU, for any other plane (an oblique
 *   plane), with or without a slab.
 * - `texture3d`: cut by the GPU out of a 3D texture of the volume. Only this
 *   value holds a 3D texture.
 *
 * The names and their meaning are stable. A 6.x release can add new values, so
 * keep a default case.
 */
export type RenderPlanReslice = 'none' | 'gather' | 'resample' | 'texture3d';

/**
 * What draws a layer: WebGL, or a 2D canvas on the CPU.
 *
 * The names and their meaning are stable. A 6.x release can add new values, so
 * keep a default case.
 */
export type RenderPlanDraw = 'webgl' | 'canvas';

/**
 * How one layer (display set) of a planar viewport is drawn
 * (`PlanarViewport.getRenderPlan`). It is the one public description of a
 * render path: match an actor to its layer with `ActorEntry.displaySetId`.
 */
export type RenderPlanLayer = {
  /** The display set id of the layer. */
  displaySetId: string;
  role: BindingRole;
  /** How one plane of the layer is read. */
  reslice: RenderPlanReslice;
  /**
   * The thickness of the slab in mm, 0 without a slab. A slab combines many
   * planes, each read as `reslice` says: from the 3D texture, or by a gather
   * (a plane of the voxel grid) or a resample (any other plane) where the CPU
   * makes the slab (a slab within `rendering.planar.cpuSlab`, no WebGL, or a
   * volume that the GPU cannot take).
   */
  slab: number;
  /** What draws the layer. */
  draw: RenderPlanDraw;
  /**
   * The render backend that draws the layer, as `registerRenderBackend()`
   * registered it and `setRenderBackend()` and the `renderBackend` option
   * take it: `'gpu'`, `'cpu'` or the id of an extension backend. Never
   * `'auto'`: the plan gives the backend that `'auto'` resolved to.
   */
  backend: EffectiveRenderBackend;
  /** Why the layer is drawn this way; undefined when nothing needs saying. */
  reason?: RenderPlanReason;
};

/**
 * The detail of `Events.RENDER_PLAN_CHANGED`: the entry of one layer before
 * and after the change. `previous` is undefined for a layer that was just
 * added.
 */
export type RenderPlanChangedEventDetail = {
  renderingEngineId: string;
  viewportId: string;
  displaySetId: string;
  previous?: RenderPlanLayer;
  current: RenderPlanLayer;
  reason?: RenderPlanReason;
};

/**
 * An orientation of a planar view, as the orientation option of a display
 * set, `setOrientation` and `setViewState({ orientation })` take it:
 * - ACQUISITION: the plane of the images.
 * - AXIAL, CORONAL, SAGITTAL: the plane of that patient axis.
 * - AXIAL_REFORMAT, CORONAL_REFORMAT, SAGITTAL_REFORMAT: the axes of the
 *   images, matched to that patient axis. For images that are tilted against
 *   the patient axes the view follows the images.
 * - REFORMAT: the same, for the patient axis closest to the view on display,
 *   or closest to the acquisition when nothing is on display.
 * - View vectors: `viewPlaneNormal` and `viewUp`, orthogonal to each other.
 *   Without a `viewUp` the view takes the one of the acquisition.
 *
 * The view state keeps a reformat name as the view vectors that it stands
 * for, so `getViewState().orientation` never gives one.
 *
 * A display set that is drawn from its images shows them in their own
 * plane. Asked for another plane, a planar viewport moves it to the volume of
 * its images in place when they form a regular grid; when they do not, the
 * orientation of the view state stays as it is.
 */
export type PlanarOrientation =
  | OrientationAxis.ACQUISITION
  | OrientationAxis.AXIAL
  | OrientationAxis.CORONAL
  | OrientationAxis.SAGITTAL
  | OrientationAxis.REFORMAT
  | OrientationAxis.AXIAL_REFORMAT
  | OrientationAxis.CORONAL_REFORMAT
  | OrientationAxis.SAGITTAL_REFORMAT
  | OrientationVectors;

/**
 * The descriptor of a display set as a planar viewport reads it.
 *
 * @internal
 */
export interface PlanarDisplaySetDescriptor extends DisplaySetDescriptor {
  imageIds: string[];
  volumeId?: string;
  image?: IImage;
  imageData?: vtkImageData;
  useWorldCoordinateImageData?: boolean;
  reference?: ViewportDataReference;
  /**
   * Set on a descriptor that names a volume and has no image ids of its
   * own: its image ids are those of the volume in the cache.
   */
  volumeOnly?: boolean;
}

/**
 * What one planar viewport wants of a display set that it mounts, given to
 * `setDisplaySets` and `addDisplaySet`. What is true of the data (its image
 * ids, its volume id) is registered once in `displaySetRegistry`; these
 * options are of this mount only, so one display set can show its images in
 * one viewport and a cut of its volume in another under the same id.
 *
 * There is no mode: a mount that still passes `mode` is ignored, with one
 * warning on the console. The mount draws the images of the display set (the
 * frame path) unless one of these holds, and then it draws cuts of the
 * volume of the images (the volume path):
 * - the display set is registered with a `volumeId` and no image ids;
 * - `orientation` (else the orientation of the viewport options) is
 *   anything but `ACQUISITION`: a named plane or view vectors, also when that
 *   plane is the plane of the images;
 * - `appearance.slabThickness` asks for a slab;
 * - the volume of the display set is a dynamic (4D) volume of the cache;
 * - the display set is no source (`role`): a layer of other images, as the
 *   PT of a fusion, is cut out of its own volume at the plane of the source
 *   image on display, so it is placed by its position, whatever the path of
 *   the source. The source keeps its own path.
 * The last four need images that form a volume. A named plane on images
 * that form none draws the images when it is their plane, and fails the
 * mount otherwise. A `volumeId` of the display set or of these options never
 * chooses the volume. A display set that is mounted on its images moves to
 * the volume in place later, by itself, when the pane is asked for what only
 * a volume draws. The application has nothing to call for it.
 */
export interface PlanarMountOptions {
  /** @internal A cached segmentation representation supplied by tools to addDisplaySet. */
  segmentationOverlay?: Extract<
    ViewportDataReference,
    { kind: 'segmentation' }
  >;
  /**
   * The orientation of the mount. `ACQUISITION`, the default, draws the
   * images; any other orientation draws a cut of the volume of the images.
   */
  orientation?: PlanarOrientation;
  /**
   * The index, in the registered image ids, of the image that the mount
   * shows first: the image of a display set drawn from its images, the slice
   * of a volume in the plane of its images. Without it the images start at
   * the first one and a volume at its middle slice. A volume in another
   * orientation (sagittal, coronal, oblique) does not read it and shows its
   * middle slice: start such a mount with `initialViewReference`.
   */
  initialImageIdIndex?: number;
  /**
   * The view reference that the source starts at, in any orientation: what
   * `setViewReference` takes (a `referencedImageId`, a point with a plane,
   * a slice index of the view), applied as `setViewReference` applies it,
   * before the first draw and the first `NEW_IMAGE`, so no other slice is
   * drawn or reported first. A reference that the mount cannot show
   * (`isReferenceViewable` with navigation, for example a plane of another
   * orientation) is ignored with a warning, and the mount shows its default
   * slice, or the image of `initialImageIdIndex`. An overlay follows the
   * source and does not read it.
   */
  initialViewReference?: ViewReference;
  /**
   * The appearance that the display set has in this viewport from its first
   * draw: its overrides, merged over those set before the mount. The mount
   * draws once with it and fires `DISPLAY_SET_APPEARANCE_CHANGED` once, with
   * cause `'mount'`. A slab in it (`slabThickness`) takes part in the choice
   * of the render path, so the first draw is already the slab.
   */
  appearance?: Partial<PlanarDisplaySetAppearance>;
  /**
   * The volume that the display set shows on the volume path, in place of
   * the `volumeId` of its registration, so two viewports can show two
   * volumes of one display set (a reduced one and the full one). Without
   * either, the volume id is made from the image ids
   * (`utilities.getDefaultVolumeId`). A display set drawn from its images
   * does not read it.
   */
  volumeId?: string;
  /**
   * Per-display-set render backend override, taking precedence over the
   * global `rendering.planar.renderBackend` configuration. 'cpu' pins this
   * display set to CPU rendering (e.g. to bound GPU memory for a thumbnail
   * viewport mounted next to GPU viewports); 'gpu' pins it to the GPU;
   * 'auto' resolves from capability detection even when the global backend
   * is pinned. Pinned display sets keep their backend across global
   * setRenderBackend() switches. When omitted, the global configuration
   * decides.
   */
  renderBackend?: RenderBackendValue;
  role?: BindingRole;
  /**
   * Preferred texture storage for this planar image. Omit to inherit
   * rendering.planar.textureMode. Use 'auto' to let the device decide
   * even if the application has set a global preference.
   */
  textureMode?: import('../../../types').TextureMode;
}

/**
 * A load of an image of a stack that failed for good: the error, and the
 * image by its id and its index in the stack.
 *
 * @internal
 */
export interface PlanarStackImageLoadFailure {
  error: unknown;
  imageIdIndex: number;
  imageId: string;
}

/**
 * What a planar viewport keeps of a display set that it mounted: the facts
 * of the descriptor, read once at the mount, whether it is on the volume
 * path, and the options of the mount. A change of the registration after the
 * mount does not reach it; the next mount reads the registration again.
 *
 * @internal
 */
export interface PlanarMountedDisplaySet {
  /** A copy of the descriptor that the mount read. */
  descriptor: PlanarDisplaySetDescriptor;
  /**
   * Whether the display set is on the volume path: by its mount, or by a
   * move since (`PlanarViewport.ensureVolume`). A display set on the volume
   * path stays there until the next mount.
   */
  onVolumePath: boolean;
  /**
   * The `volumeId` of the mount options, which the options of a display set
   * drawn from its images do not keep: the volume that it shows once it
   * moves to the volume path.
   */
  requestedVolumeId?: string;
  /**
   * The options of the mount, without the appearance (applied once), with
   * the role and, on the volume path, the id of the volume that it shows.
   */
  options: Omit<PlanarMountOptions, 'appearance'>;
}

/** @internal */
export interface PlanarDataLoadOptions {
  acquisitionOrientation?: PlanarViewState['orientation'];
  orientation: PlanarOrientation;
  renderMode: PlanarEffectiveRenderMode;
  volumeId: string;
  /** The `initialImageIdIndex` of the mount. */
  initialImageIdIndex?: number;
  /**
   * The descriptor that the viewport read for the mount, so the provider
   * does not read the registry again.
   */
  descriptor?: PlanarDisplaySetDescriptor;
}

/** @internal */
export interface PlanarPayload {
  imageIds: string[];
  // Undefined means "no initial slice was requested" - the volume acquisition
  // view centers in that case (see createInitialVolumeSliceState). A concrete
  // number (including an explicit 0) is honored. Consumers that need a scalar
  // placeholder index default it locally with `?? 0`.
  initialImageIdIndex?: number;
  volumeId: string;
  renderMode: PlanarEffectiveRenderMode;
  acquisitionOrientation?: PlanarViewState['orientation'];
  imageVolume?: IImageVolume;
  image?: IImage;
  imageData?: vtkImageData;
  useWorldCoordinateImageData?: boolean;
  reference?: ViewportDataReference;
}

export interface PlanarAppearanceProps extends BaseAppearanceProps {
  colormap?: AppearanceColormap;
  voiRange?: VOIRange;
  voiLUTFunction?: VOILUTFunctionType;
  /** Use the file's VOI LUT Sequence. Setting a different function normally selects a window instead. */
  useVOILUTSequence?: boolean;
  invert?: boolean;
}

export type PlanarDisplayArea = Omit<DisplayArea, 'scale'> & {
  scale?: PlanarScaleInput;
  scaleMode?: CameraScaleMode;
};

export type PlanarViewportInputOptions = Omit<
  ViewportInputOptions,
  'displayArea' | 'renderMode'
> & {
  displayArea?: PlanarDisplayArea;
};

/**
 * The framing of a planar view. `zoom`, `scale` and `pan` describe the
 * picture on the screen against the plain fit of the slice, as tools read
 * and write them. `scaleMode` and `fitScale` describe how the view fits the
 * canvas, so that `setViewFraming(getViewFraming())` changes no pixel, and
 * on a viewport of another size gives the same fit.
 */
export interface PlanarViewFraming extends ViewFraming {
  displayArea?: PlanarDisplayArea;
  /** The scale of each canvas axis against the plain fit of the slice. */
  scale?: Point2;
  /** The scale mode of the view state. */
  scaleMode?: CameraScaleMode;
  /**
   * The scale of the view state: against the display area when there is
   * one, against the fit of the stretched slice for `scaleMode: 'fitAspect'`,
   * and against the plain fit otherwise. A patch with it takes it in place of
   * `scale` and `zoom`, unless the `zoom` of the patch differs from the
   * vertical value of its `scale`: that zoom was changed in a copy of a
   * framing, so the zoom gives the size and the `fitScale` is not used.
   */
  fitScale?: Point2;
}

export interface PlanarViewFramingSelector extends ViewFramingSelector {
  scale?: boolean;
  scaleMode?: boolean;
  fitScale?: boolean;
}

export type PlanarSliceState =
  | { kind: 'stackIndex'; imageIdIndex: number }
  | { kind: 'volumePoint'; sliceWorldPoint: Point3 };

export interface PlanarViewState {
  orientation?: PlanarOrientation;
  slice?: PlanarSliceState;
  anchorWorld?: Point3;
  anchorCanvas?: ViewAnchor;
  scale?: PlanarScaleInput;
  scaleMode?: CameraScaleMode;
  rotation?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
  displayArea?: PlanarDisplayArea;
  /**
   * The dimension group that the viewport shows of a dynamic (4D) volume,
   * from 1. Undefined: the viewport shows the dimension group of the volume
   * (`volume.dimensionGroupNumber`) and follows its changes. An explicit
   * group must be an integer in range. An invalid choice throws RangeError.
   */
  dimensionGroupNumber?: number;
}

export interface PlanarResolvedICamera extends ICamera<PlanarScaleInput> {
  framingScale?: Point2;
  scaleMode?: CameraScaleMode;
}

export interface PlanarProperties {
  blendMode?: BlendModes;
  interpolationType?: InterpolationType;
  slabThickness?: number;
  /**
   * The sharpening of the picture, as the legacy `setProperties({
   * sharpening })`: a render pass of the viewport on the GPU, the same
   * convolution of the canvas on the CPU. 0 is none. Read from the source
   * display set.
   */
  sharpening?: number;
  /**
   * The smoothing of the picture, as the legacy `setProperties({ smoothing
   * })`: a render pass of the viewport on the GPU, the same convolution of
   * the canvas on the CPU. 0 is none. Read from the source display set.
   */
  smoothing?: number;
}

export type PlanarDisplaySetAppearance = PlanarAppearanceProps &
  PlanarProperties;

/** @internal */
export interface PlanarRenderPathRuntime {
  renderMode: PlanarEffectiveRenderMode;
}

/** @internal */
export interface PlanarActiveViewRuntime {
  activeSourceICamera?: PlanarResolvedICamera;
}

/** @internal */
export interface PlanarDataProvider extends DataProvider {
  load(
    displaySetId: string,
    options?: PlanarDataLoadOptions
  ): Promise<LoadedData<PlanarPayload>>;
}

export interface PlanarViewportInput
  extends Omit<ViewportInput, 'defaultOptions'> {
  defaultOptions: PlanarViewportInputOptions;
  dataProvider?: DataProvider;
  renderPathResolver?: RenderPathResolver;
}

/** @internal */
export interface PlanarViewportRenderContext extends BaseViewportRenderContext {
  renderingEngineId: string;
  type: 'planar';
  viewport: {
    element: HTMLDivElement;
    getSourceDisplaySetId(): string | undefined;
    invalidateResolvedView(): void;
    /**
     * Tells the viewport that a stack path shows a new image of `displaySetId`,
     * whose default window, invert and VOI LUT function were
     * `previousDefaults` before. The viewport fires
     * `DISPLAY_SET_APPEARANCE_CHANGED` with cause `'default'` when one of
     * them on display changed with it.
     */
    notifyDefaultAppearanceOfNewImage?(
      displaySetId: string,
      previousDefaults: Pick<
        PlanarDisplaySetAppearance,
        'voiRange' | 'invert' | 'voiLUTFunction'
      >
    ): void;
    /**
     * Tells the viewport that the source, drawn from its images, shows a new
     * image. The camera of the source is at the plane of that image only now,
     * so the overlays cut out of their own volume take that plane.
     */
    notifySourceImagePlaced?(): void;
    /**
     * For a layer drawn from its images over a source that has not placed the
     * image asked for last: resolves when that load ends, with whether the
     * source shows the image. Undefined for the source itself, and for a
     * source that shows what was asked for.
     */
    whenSourceImageShown?(displaySetId: string): Promise<boolean> | undefined;
    /**
     * The image that the source, drawn from its images, was asked for last and
     * does not show yet, so that a layer loads its image of that place at the
     * same time. Undefined for a source that shows what was asked for.
     */
    getAwaitedSourceImageId?(): string | undefined;
    getViewState(): PlanarViewState;
    isCurrentDisplaySetId(displaySetId: string): boolean;
    getOverlayActors(): ActorEntry[];
    /**
     * Whether the volume slice path of `displaySetId` may draw the acquired frames in
     * place of a reduced slice. The render path adds the check of the
     * acquisition plane.
     */
    canDrawAcquiredFrames?(displaySetId: string): boolean;
    /**
     * Decides the render path of each layer again, and holds the draws until
     * that is done.
     */
    updateRenderingPipeline?(): void;
    /**
     * Reads the render plan entry of `displaySetId` again after its render path
     * changed what the entry reads (`slabTooLarge`), and fires
     * `RENDER_PLAN_CHANGED` when it changed.
     */
    refreshRenderPlan?(displaySetId: string): void;
  };
  renderPath: PlanarRenderPathRuntime;
  view: PlanarActiveViewRuntime;
  display: {
    requestRender(): void;
    /**
     * Runs a task at the start of the next frame of the rendering engine,
     * before the engine draws; a render that the task asks for draws in that
     * frame (`runBeforeNextRender`). Returns the function that drops the task.
     */
    scheduleBeforeRender?(task: () => void): () => void;
    /**
     * Draws the viewport into its WebGL context without showing it and
     * without an event (`prepareViewport` of the rendering engine), so that
     * vtk.js builds the GL resources of what it shows. Returns false when
     * nothing was drawn.
     */
    drawWithoutShowing?(): boolean;
    renderNow(): void;
    setNeedsRender(): void;
    /** Mark a completed Canvas layer. The viewport announces the finished composite. */
    markRendered(): void;
    activateRenderMode(renderMode: PlanarEffectiveRenderMode): void;
  };
  cpu: {
    canvas: HTMLCanvasElement;
    /** Maps projected labelmaps into the source frame, even after a fusion layer. */
    getSourceFrameData?(): CPUIImageData | undefined;
    composition: {
      clearedRenderPassId: number;
      renderPassId: number;
    };
    context: CanvasRenderingContext2D;
    /**
     * The background colour the viewport was created with, as red, green and
     * blue from 0 to 1, or undefined for black. It is the colour the
     * rendering engine gives the renderer of the viewport, so the CPU draw
     * step clears its canvas to what the GPU draw step clears to.
     */
    getBackground?(): ArrayLike<number> | undefined;
  };
  vtk: {
    renderer: vtkRenderer;
    canvas: HTMLCanvasElement;
    /** Size of the frame being drawn, even before the context pool copies it. */
    rasterSize?: Pick<HTMLCanvasElement, 'width' | 'height'>;
  };
}

type PlanarContextBase = Pick<
  PlanarViewportRenderContext,
  'viewportId' | 'renderingEngineId' | 'type'
>;

/** @internal */
export type PlanarCpuImageAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'cpu'
  >;

/** @internal */
export type PlanarCpuVolumeAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'cpu'
  >;

/** @internal */
export type PlanarVtkImageAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'vtk'
  >;

/** @internal */
export type PlanarVtkVolumeAdapterContext = PlanarContextBase &
  Pick<
    PlanarViewportRenderContext,
    'viewport' | 'renderPath' | 'view' | 'display' | 'vtk'
  >;
