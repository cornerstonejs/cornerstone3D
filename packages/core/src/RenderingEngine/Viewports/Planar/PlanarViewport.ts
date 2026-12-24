import {
  CONTENT_MODE_MEMBER,
  readContentMode,
  type ViewportContentMode,
} from '../../../internal/viewportContentMode';
import { type CropPlane, updatePlanarCrop } from './planarCrop';
import { noteImageTextureSize } from './planarImageTextureLimit';
import { drawCpuPropLines, isCpuDrawnProp } from './planarCpuPropLines';
import { canvasFrameReady, watchCanvas } from '../../helpers/canvasRecovery';
import type { VOILUTState } from '../../../types';
import validateDimensionGroup from '../../../utilities/validateDimensionGroup';
import {
  readVOILUTState,
  type VOILUTDefaults,
} from '../../helpers/planarImageRendering';
import { vec3 } from 'gl-matrix';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import {
  getEffectiveRenderBackend,
  hasFailedDraw,
  isWebGLUnavailable,
  recordFailedDraw,
  validateTextureMode,
} from '../../../init';
import {
  Events,
  MetadataModules,
  OrientationAxis,
  ViewportStatus,
  ViewportType,
  VOILUTFunctionType,
} from '../../../enums';
import { PlanarRenderModeId } from './planarRenderModeIds';
import { coreLog } from '../../../utilities/logger';
import {
  getRenderBackendForRenderMode,
  getRenderBackendSlotForRenderMode,
  getRenderSurfaceForRenderMode,
  isImageRenderMode,
  isVolumeRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { EffectiveRenderBackend } from '../../../types/RenderBackendRegistry';
import type {
  ActorEntry,
  CPUIImageData,
  ICamera,
  IDynamicImageVolume,
  IImage,
  IImageData,
  IImageVolume,
  IStackInput,
  ImageActor,
  Mat3,
  OrientationVectors,
  Point2,
  Point3,
  ReferenceCompatibleOptions,
  ReferenceViewableCheck,
  ScrollOptions,
  VOIRange,
  ViewReference,
  ViewReferenceSpecifier,
} from '../../../types';
import { isImageActor } from '../../../utilities/actorCheck';
import { isAcquisitionPlaneNormal } from '../../../utilities/isAcquisitionPlaneNormal';
import cache from '../../../cache/cache';
import type { PlaneRestriction } from '../../../types/IViewport';
import { deepClone } from '../../../utilities/deepClone';
import { deepEqual } from '../../../utilities/deepEqual';
import { announceViewChange } from '../../../utilities/viewChangeBridge';
import imageIdToURI from '../../../utilities/imageIdToURI';
import { getImageDataMetadata } from '../../../utilities/getImageDataMetadata';
import {
  getImageFrame,
  getOrientationAxes,
} from '../../../utilities/imageFrame';
import { getNormalizedAspectRatio } from '../../../utilities/getNormalizedAspectRatio';
import { indexStackDimensionGroups } from '../../../utilities/getViewportDimensionGroup';
import triggerEvent from '../../../utilities/triggerEvent';
import eventTarget from '../../../eventTarget';
import getMinMax from '../../../utilities/getMinMax';
import renderingEngineCache from '../../renderingEngineCache';
import {
  calculateCameraPosition,
  getOrientationFromScanAxisNormal,
} from '../../helpers/getCameraVectors';
import getDevicePixelSize from '../../helpers/getDevicePixelSize';
import { keepInlineStyles } from '../../helpers/keepInlineStyles';
import * as metaData from '../../../metaData';
import type {
  LoadedData,
  ViewportDataBinding,
  ViewportDataReference,
} from '../ViewportArchitectureTypes';
import BaseViewport from '../BaseViewport';
import { disableViewportWidgets } from '../viewportWidgets';
import { isSegmentationOverlayData } from '../renderingFidelity';
import type { ViewportWidget } from '../Volume3D/VolumeViewport3DTypes';
import type { ViewReferenceContext } from '../viewReferenceCompatibility';
import {
  getReferencedImageIdOfContexts,
  getStackImageHalfSlices,
  hasImagePosition,
  hasNeighbourImageAtSamePosition,
  isOnTurnedSlice,
  isViewReferenceViewable,
  isViewReferenceViewableAsVolume,
} from '../viewReferenceCompatibility';
import {
  SLICE_BAND_MEMBER,
  isPointInSliceBand,
  type SliceBand,
} from '../../../utilities/sliceBand';
import toCacheVolumeId from '../../helpers/toCacheVolumeId';
import {
  displaySetShapeError,
  labelmapDescriptor,
  registerTemporaryDisplaySet,
  getVolumeOrImageDisplaySet,
  isImageDisplaySet,
} from '../displaySetAccess';
import scrollViewport from '../viewportScroll';
import { DefaultPlanarDataProvider } from './DefaultPlanarDataProvider';
import { getPlanarWorldToIndexMatrix } from './planarImageData';
import { createPlanarRenderPathResolver } from './PlanarRenderPathResolver';
import { defaultPlanarRenderPathDecisionService } from './PlanarRenderPathDecisionService';
import type {
  PlanarRenderModeDecision,
  PlanarRenderPathDecisionOptions,
} from './PlanarRenderPathDecisionService';
import {
  normalizePlanarOrientation,
  selectPlanarRenderPath,
} from './planarRenderPathSelector';
import type { SelectedPlanarRenderPath } from './planarRenderPathSelector';
import { clonePlanarOrientation } from './planarOrientationAndScaling';
import {
  getShownSliceImageIds,
  getShownVolume,
  notifyDimensionGroup,
  getOwnDimensionGroupNumber,
  getShownDimensionGroupNumber,
} from '../volumeDimensionGroup';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import {
  getPlanarRotationAfterFlips,
  normalizePlanarRotation,
} from './planarViewFraming';
import {
  cloneDisplayArea,
  createDefaultPlanarViewState,
  normalizePlanarViewState,
  withDisplayAreaFraming,
} from './planarViewState';
import {
  normalizePlanarScale,
  normalizePlanarScaleMode,
  type PlanarScaleInput,
} from './planarCameraScale';
import {
  fitPlanarCameraClippingRange,
  type DerivedPlanarFraming,
} from './planarRenderCamera';
import {
  getPlanarProjectionPan,
  getPlanarProjectionScale,
  getPlanarProjectionSnapshot,
  getPlanarProjectionZoom,
  type PlanarProjectionSnapshot,
} from './planarProjectionAdapter';
import {
  getPlanarViewStateCanvasDimensions,
  resolvePlanarViewportView,
} from './PlanarResolvedView';
import {
  createPlanarCpuVolumeSliceBasis,
  createPlanarVolumeSliceBasis,
  getPlanarVolumeSliceGrid,
  getPointOfTurnedView,
  getVolumeImageIdIndexWorldPoint,
  placePointOnGridSlice,
} from './planarSliceBasis';
import type {
  PlanarCanvasFrameRendering,
  PlanarRendering,
  PlanarVtkFrameRendering,
  PlanarVtkGpuVolumeSliceRendering,
} from './planarRuntimeTypes';
import type { FidelityDisplay } from '../../helpers/fidelityIndicator/displaySpacingOfViewport';
import {
  fidelityLinesFromBindings,
  imageQualityStatusOf,
} from '../../helpers/fidelityIndicator/collectFidelityLines';
import {
  type FidelityLine,
  isReduced,
  reductionFactorsOf,
} from '../../helpers/fidelityIndicator/fidelityIndicatorState';
import PlanarMountedData from './PlanarMountedData';
import {
  createRenderPlanLayer,
  isSameRenderPlanLayer,
} from './planarRenderPlan';
import PlanarViewReferenceController from './PlanarViewReferenceController';
import { getOrientationOfReference } from './planarReferenceOrientation';
import {
  getPlanarImageReferenceForStack,
  getPlanarReferenceForViewableCheck,
  hasNonFiniteViewReferenceGeometry,
  locatesOnlyByPoint,
} from './planarViewReference';
import { applyCanvasSharpeningSmoothing } from './planarCanvasSharpeningSmoothing';
import { createSharpeningSmoothingRenderPasses } from '../../renderPasses/createSharpeningSmoothingRenderPasses';
export type { PlanarReferenceContext } from './PlanarViewReferenceController';
import type {
  PlanarViewState,
  PlanarDisplaySetAppearance,
  PlanarDataProvider,
  PlanarDisplayArea,
  PlanarEffectiveRenderMode,
  PlanarOrientation,
  PlanarPayload,
  PlanarDisplaySetDescriptor,
  PlanarMountedDisplaySet,
  PlanarMountOptions,
  PlanarViewFraming,
  PlanarViewFramingSelector,
  PlanarViewportRenderContext,
  PlanarViewportInput,
  PlanarViewportInputOptions,
  RenderPlanChangedEventDetail,
  RenderPlanLayer,
  RenderPlanReason,
} from './PlanarViewportTypes';

type ResolvedPlanarViewportView = NonNullable<
  ReturnType<typeof resolvePlanarViewportView>
>;

type ResolvedViewCache = {
  sourceDisplaySetId?: string;
  canvasHeight: number;
  canvasWidth: number;
  data?: LoadedData<PlanarPayload>;
  rendering?: PlanarRendering;
  resolvedView: ResolvedPlanarViewportView;
  revision: number;
  viewState: PlanarViewState;
};

export type PlanarResetViewStateOptions = {
  resetPan?: boolean;
  resetZoom?: boolean;
  resetOrientation?: boolean;
  resetFlip?: boolean;
  /**
   * Turns the view back to rotation 0. True by default. With `false` the
   * rotation stays, and a reset of the pan and the zoom fits the turned slice.
   */
  resetRotation?: boolean;
  /**
   * Puts the viewport back on the dimension group of its dynamic volume
   * (`PlanarViewState.dimensionGroupNumber` undefined). True by default; a
   * reset for a resize keeps the dimension group.
   */
  resetDimensionGroup?: boolean;
};

const log = coreLog.getLogger('RenderingEngine', 'PlanarViewport');

/**
 * The class of the canvas that shows the picture of a viewport. The rendering
 * engine gives it to the canvas it makes (`getOrCreateCanvas`); a planar
 * viewport moves it to its CPU canvas while it draws there, as the legacy CPU
 * stack viewport drew into the canvas of that class.
 */
const CANVAS_CSS_CLASS = 'cornerstone-canvas';

/**
 * Blending translucent slices, compositing labelmaps and applying image
 * filters all read pixels back from this canvas. Request a context optimized
 * for frequent reads before the first draw so the browser can avoid repeated
 * GPU readbacks.
 */
const CPU_CANVAS_CONTEXT_ATTRIBUTES: CanvasRenderingContext2DSettings = {
  willReadFrequently: true,
};

/**
 * How long the slab of a display set that draws a slab from the 3D texture
 * must rest before a slab that the CPU computes
 * (`rendering.planar.cpuSlab`) takes it back from the 3D texture: 1000 ms.
 * A slab handle moves the slab many times a second, so while it is dragged
 * over the threshold and back the 3D texture stays, and is mounted once.
 */
export const CPU_SLAB_RETURN_DELAY_MS = 1000;

type PlanarSlabAppearance = Pick<
  PlanarDisplaySetAppearance,
  'slabThickness' | 'blendMode'
>;

/**
 * @internal The order of the view props of a renderer after a remount, in
 * which the props that the new attachment added (`mountedProps` that are in
 * `propsAfter` but not in `propsBefore`) take the place of the first prop that
 * the remount removed (in `propsBefore`, not in `propsAfter`). Every other
 * prop keeps its order, and a prop that something else added during the
 * remount stays at the end. Returns undefined when the order does not change:
 * nothing was removed (the old attachment drew no vtk actor, or the remount
 * failed or went stale), or nothing was added.
 */
export function getRemountedViewPropOrder<T>(
  propsBefore: readonly T[],
  propsAfter: readonly T[],
  mountedProps: readonly T[]
): T[] | undefined {
  const before = new Set(propsBefore);
  const after = new Set(propsAfter);
  const added = mountedProps.filter(
    (prop) => after.has(prop) && !before.has(prop)
  );
  const addedSet = new Set(added);

  if (!added.length || propsBefore.every((prop) => after.has(prop))) {
    return;
  }

  const order: T[] = [];
  let placed = false;

  for (const prop of propsBefore) {
    if (after.has(prop)) {
      order.push(prop);
    } else if (!placed) {
      order.push(...added);
      placed = true;
    }
  }

  order.push(
    ...propsAfter.filter((prop) => !before.has(prop) && !addedSet.has(prop))
  );

  return order.every((prop, index) => prop === propsAfter[index])
    ? undefined
    : order;
}

/**
 * Puts the view props of a renderer in the given order. The props from the
 * first one out of place on are removed and added again, which keeps their
 * scene graph nodes. vtk.js 36.4.1 does not move an existing scene graph node
 * when the props change order (the `enforceOrder` move of
 * `vtkViewNode.addMissingNodes` passes the wrong arguments), and draws in the
 * order of the nodes. So the nodes of the props that were added again are
 * removed as well, and the next build pass makes them again, after the new
 * props, in the order of the props. A volume texture lives outside the node
 * and is not uploaded again.
 */
function applyViewPropOrder(
  renderer: PlanarViewportRenderContext['vtk']['renderer'],
  order: unknown[]
): void {
  const props = renderer.getViewProps() as unknown[];
  const first = order.findIndex((prop, index) => props[index] !== prop);

  if (first < 0) {
    return;
  }

  const moved = order.slice(first) as ReturnType<typeof renderer.getViewProps>;
  const rendererNode = renderer
    .getVTKWindow?.()
    ?.getViews?.()?.[0]
    ?.getViewNodeFor?.(renderer);

  moved.forEach((prop) => renderer.removeViewProp(prop));
  moved.forEach((prop) => {
    renderer.addViewProp(prop);

    const node = rendererNode?.getViewNodeFor(prop);

    if (node) {
      rendererNode.removeNode(node);
    }
  });
}

/** The vtk actors of the actor entries of a binding. */
function getBindingActors(
  binding: ViewportDataBinding<PlanarDisplaySetAppearance> | undefined
): unknown[] {
  if (!binding) {
    return [];
  }

  const entries =
    binding.getActorEntries?.(binding.data) ??
    [binding.getActorEntry?.(binding.data)].filter(Boolean);

  return entries.map((entry) => entry.actor);
}

/** The slab thickness and the blend mode of an appearance. */
function getSlabAppearance(
  props: PlanarDisplaySetAppearance | undefined
): PlanarSlabAppearance {
  return {
    slabThickness: props?.slabThickness,
    blendMode: props?.blendMode,
  };
}

/**
 * What `loadPlanarData` gives for a display set: its registration and its
 * loaded data, the render path decision, the inputs of that decision and the
 * backend that the configuration gave for it, and the orientation that the
 * options ask for.
 */
type PlanarDataLoad = {
  dataSet: PlanarDisplaySetDescriptor;
  data: LoadedData<PlanarPayload>;
  selectedPath: SelectedPlanarRenderPath;
  resolvedOrientation: PlanarViewState['orientation'];
  decisionOptions: PlanarRenderPathDecisionOptions;
  renderBackend: EffectiveRenderBackend;
};

/**
 * What `setDisplaySets` loaded for a display set, with the best image of the
 * stack that the cache has now. A progressive load can bring a better stage
 * of the first image after the load and before the mount, and the render
 * paths only take the stages that come after their mount.
 */
function withBestCachedImage(loaded: PlanarDataLoad): PlanarDataLoad {
  const { image } = loaded.data;
  const cachedImage = image ? cache.getImage(image.imageId) : undefined;

  if (
    !cachedImage ||
    imageQualityStatusOf(cachedImage) <= imageQualityStatusOf(image)
  ) {
    return loaded;
  }

  return { ...loaded, data: { ...loaded.data, image: cachedImage } };
}

/**
 * Whether the volume that `setDisplaySets` loaded for a display set left the
 * cache since: the cache deletes the image data of a volume that it removes,
 * so that volume can no longer be drawn.
 */
function isRemovedVolume({ data }: PlanarDataLoad): boolean {
  const { imageVolume } = data;

  return (
    Boolean(imageVolume) &&
    (!imageVolume.imageData || imageVolume.imageData.isDeleted())
  );
}

/**
 * Whether two render path decisions of one display set have the same inputs
 * from the display sets that are mounted: the backend that an overlay takes
 * from the source, the slab of the stored appearance, and the volume path
 * that an overlay takes from the source. The other inputs come from the
 * options and the orientation of the display set.
 */
function hasSameMountInputs(
  a: PlanarRenderPathDecisionOptions,
  b: PlanarRenderPathDecisionOptions
): boolean {
  return (
    a.renderBackend === b.renderBackend &&
    a.slabThickness === b.slabThickness &&
    (!a.slabThickness ||
      (a.screenPixels === b.screenPixels &&
        deepEqual(a.orientation, b.orientation))) &&
    a.blendMode === b.blendMode &&
    a.dimensionGroupNumber === b.dimensionGroupNumber &&
    Boolean(a.preferVolumePath) === Boolean(b.preferVolumePath)
  );
}

// A derived slice may have no registry entry or cached image. Carry its
// mount through getDisplaySets without serializing pixels or vtk objects.
const localImage = Symbol('localImage');
type OverlayOptions = PlanarMountOptions & {
  [localImage]?: { id: string; descriptor: PlanarDisplaySetDescriptor };
};

function overlayDescriptor(
  displaySetId: string,
  options: OverlayOptions,
  role = options.role
) {
  const image = options[localImage];
  if (!image && !options.segmentationOverlay) return;
  if (role !== 'overlay') {
    throw new Error(
      'A segmentation overlay cannot replace the source display set'
    );
  }
  if (image) {
    if (image.id !== displaySetId)
      throw new Error('A derived image belongs to a different display set');
    return image.descriptor;
  }
  return labelmapDescriptor(options.volumeId, options.segmentationOverlay);
}

/**
 * What `loadPlanarData` takes beside the options of the mount.
 */
type PlanarDataLoadContext = {
  /** Decisions already made by this remount, including loads still in flight. */
  pendingModes?: Map<string, PlanarEffectiveRenderMode>;
  /**
   * What this gave for the display set before `setDisplaySets` removed the
   * shown display sets.
   */
  loaded?: PlanarDataLoad;
  /** The descriptor of a mounted display set, in place of the registration. */
  descriptor?: PlanarDisplaySetDescriptor;
  /**
   * The display set is on the volume path, or moves to it: the decision
   * takes the volume path whatever the orientation.
   */
  preferVolumePath?: boolean;
  /**
   * The display set is mounted on its images and stays there: no decision
   * runs (`PlanarRenderPathDecisionService.selectFramePath`).
   */
  keepsFramePath?: boolean;
};

/**
 * What a display set that moves from the frame path to the volume path
 * keeps of the request that moves it.
 */
type PlanarVolumeMove = {
  /**
   * The orientation of the view state before the request gave it another
   * one, which a move that fails puts back.
   */
  orientationBefore?: PlanarViewState['orientation'];
  /** The view reference of another plane that the view goes to once moved. */
  viewReference?: ViewReference;
};

class PlanarViewport extends BaseViewport<
  PlanarViewState,
  PlanarDisplaySetAppearance,
  PlanarViewportRenderContext,
  PlanarViewFraming,
  PlanarViewFramingSelector
> {
  readonly type = ViewportType.PLANAR;
  readonly renderingEngineId: string;
  readonly canvas: HTMLCanvasElement;
  /** The x offset of the viewport in the offscreen canvas of a tiled engine. */
  sx: number;
  /** The y offset of the viewport in the offscreen canvas of a tiled engine. */
  sy: number;
  sWidth: number;
  sHeight: number;
  defaultOptions: PlanarViewportInputOptions;
  suppressEvents = false;
  /**
   * The display area that `resetViewState` goes back to: the last one given
   * with `storeAsInitialCamera: true`, in `defaultOptions` or in a view state
   * patch.
   */
  private initialDisplayArea?: PlanarDisplayArea;
  private readonly stopWatchingCanvases: () => void;
  /** Whether a canvas shows a draw of display sets, see `clearLastPicture`. */
  private showsPicture = false;
  /** A `setDisplaySets` removes the shown display sets and mounts new ones. */
  private replacesDisplaySets = false;
  /** See `registerBeforeDrawTask`. */
  private readonly beforeDrawTasks = new Set<() => void>();
  /** Set when a render path draws in `render()` instead of the engine. */
  private drewOutsideEngine = false;
  /**
   * The request of the mount of `mountDisplaySets` that holds a CPU draw now.
   * Only the newest mount holds it: a mount that a newer one replaced neither
   * holds nor releases it.
   */
  private mountCpuDrawHoldRequestId?: number;
  /** Set when a CPU draw was asked for while a mount held it. */
  private cpuDrawHeldByMount = false;
  /** Only the most recent request can release a pending frame. */
  private heldImageLoad?: Promise<void>;
  /** The images of `addImages` that hold the draws until they are mounted. */
  private heldLayerImages = 0;
  /** The renderings of a source that a drawn frame showed. */
  private readonly drawnRenderings = new WeakSet<PlanarRendering>();
  /** Gives the element and its canvas back the layers they had before. */
  private readonly restoreLayerStyles: () => void;
  /**
   * Set once the viewport warned that the CPU path does not draw the props
   * that the application added to its vtk.js renderer. A draw on the GPU
   * clears it.
   */
  private warnedOfHiddenRendererContent = false;
  /** The widgets that tools keep on the viewport, by id. */
  protected readonly widgets = new Map<string, ViewportWidget>();
  protected renderContext: PlanarViewportRenderContext;

  private readonly mountedData: PlanarMountedData;
  private readonly viewReferences: PlanarViewReferenceController;
  /** The `initialViewReference` of the source that mounts now. */
  private pendingInitialViewReference?: {
    displaySetId: string;
    viewRef: ViewReference;
  };
  /** True while `applyInitialViewReference` runs. */
  private stagesInitialViewReference = false;
  private cpuCanvas?: HTMLCanvasElement;
  private temporaryImage?: ReturnType<typeof registerTemporaryDisplaySet>;
  private resolvedViewCache?: ResolvedViewCache;
  private resolvedViewCacheRevision = 0;
  // Canvas CSS dimensions, cached to avoid a forced layout reflow on every
  // resolveCachedViewState()/coordinate-transform call. Reading clientWidth/
  // clientHeight synchronously flushes layout; during annotation rendering (e.g.
  // many DICOM RT contours) the SVG annotation layer is written between those
  // reads, so each read becomes a reflow (layout thrash). The canvas CSS size
  // only changes on resize(), which clears this cache, so the hot resolve and
  // transform paths can safely reuse the cached value within a frame.
  private cachedCanvasDimensions?: {
    canvasHeight: number;
    canvasWidth: number;
  };
  private setDataRequestId = 0;
  /**
   * The commit of a `mountDisplaySets` call while it runs: the removal of
   * the shown display sets and the mount of the new ones. A newer call does
   * not stop it; it waits for its end before it removes anything.
   */
  private mountCommit?: Promise<void>;
  private renderPipelineSwapId = 0;
  private pendingRenderPipelineUpdate?: {
    update: Promise<void>;
    modes: Map<string, PlanarEffectiveRenderMode>;
  };
  // Last reported render-path error message per display set; a successful
  // render clears the entry so a genuine repeat failure after recovery is
  // reported again.
  private readonly lastRenderPathErrorByDisplaySetId = new Map<
    string,
    string
  >();
  /**
   * What the viewport keeps of each mounted display set: the descriptor that
   * the mount read, the mode that it chose and its options. Every read after
   * the mount (a live render backend switch, a slab, an orientation check,
   * the replacement of the source) reads this, not the registry.
   */
  private readonly mountedDisplaySets = new Map<
    string,
    PlanarMountedDisplaySet
  >();
  /**
   * The newest replacement of the image of each image overlay that
   * `addImages` mounted, so an older replacement that loads after a newer
   * one binds nothing.
   */
  private readonly overlayImageRequests = new Map<string, symbol>();
  /**
   * The slab that a mounted binding draws while its display set waits for a
   * remount to the render mode of a new slab (`setAppearanceState`).
   */
  private readonly withheldSlabByBinding = new WeakMap<
    object,
    PlanarSlabAppearance
  >();
  /**
   * The display sets that keep the 3D texture of a slab while their slab
   * changes (`updateGpuSlabHold`), each with the timer that lets the slab go
   * back to the CPU once it has not changed for CPU_SLAB_RETURN_DELAY_MS.
   */
  private readonly gpuSlabHolds = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  /**
   * The reason of the decision behind the mounted render mode of each display
   * set, undefined for a plain path. A display set has an entry once its
   * decision is stored.
   */
  private readonly renderPlanReasonByDisplaySetId = new Map<
    string,
    RenderPlanReason | undefined
  >();
  /** The render plan entry of each display set that the last event gave. */
  private readonly renderPlanByDisplaySetId = new Map<
    string,
    RenderPlanLayer
  >();
  /**
   * The display sets on the frame path that a pass of
   * `applyRenderingPipelineUpdate` moves to the volume path, by id, from the
   * request (`requestVolumeMove`) until a pass has moved them or failed.
   */
  private readonly volumeMoves = new Map<string, PlanarVolumeMove>();
  /** Set when a request of `volumeMoves` waits for a pass to start. */
  private volumeMovePassNeeded = false;
  /**
   * The mounted display sets that the viewport warned of once: their images
   * form no regular grid, so they stay on the frame path.
   */
  private readonly warnedOfNoVolume = new Set<string>();
  /** The passes of `applyRenderingPipelineUpdate` that hold the renders. */
  private remountRenderHolds = 0;
  /** Set when a render was asked for while a remount held the renders. */
  private renderHeldByRemount = false;

  // ── Static ───────────────────────────────────────────────────────────

  /**
   * True on a device without WebGL: the viewport then draws itself on the
   * CPU, and the rendering engine makes no WebGL context for it, as for the
   * 5.x stack viewport on such a device.
   */
  static get useCustomRenderingPipeline(): boolean {
    return isWebGLUnavailable();
  }

  // ── Constructor ──────────────────────────────────────────────────────

  constructor(args: PlanarViewportInput) {
    super(args);
    this.renderingEngineId = args.renderingEngineId;
    this.canvas = args.canvas;
    this.sx = args.sx;
    this.sy = args.sy;
    this.sWidth = args.sWidth;
    this.sHeight = args.sHeight;
    this.defaultOptions = cloneViewportOptions(args.defaultOptions || {});
    this.suppressEvents = Boolean(this.defaultOptions.suppressEvents);
    this.dataProvider = args.dataProvider || new DefaultPlanarDataProvider();
    this.renderPathResolver =
      args.renderPathResolver || createPlanarRenderPathResolver();
    this.mountedData = new PlanarMountedData({
      getBinding: (displaySetId) => this.getBinding(displaySetId),
      getFirstBinding: () => this.getFirstBinding(),
      getBindings: () => this.bindings.entries(),
      getMountedVolumeId: (displaySetId) =>
        this.getMountedVolumeId(displaySetId),
      removeDisplaySet: (displaySetId) =>
        this.removeDisplaySetBinding(displaySetId),
      promoteFirstDisplaySetToSource: () =>
        this.promoteFirstDisplaySetToSource(),
    });
    this.viewReferences = new PlanarViewReferenceController({
      viewportId: this.id,
      viewportType: this.type,
      getSourceDisplaySetId: () => this.mountedData.getSourceDisplaySetId(),
      getBinding: (displaySetId) => this.getBinding(displaySetId),
      getBindings: () => this.bindings.entries(),
      getCurrentBinding: () => this.getCurrentBinding(),
      getDisplaySetAppearance: (displaySetId) =>
        this.getDisplaySetAppearance(displaySetId),
      getMountedVolumeId: (displaySetId) =>
        this.getMountedVolumeId(displaySetId),
      getRenderContext: () => this.renderContext,
      getResolvedView: (viewArgs) => this.getResolvedView(viewArgs),
      getViewState: () => this.viewState,
      getVolumeSliceWorldPointForImageIdIndex: (imageIdIndex) =>
        this.getVolumeSliceWorldPointForImageIdIndex(imageIdIndex),
      setImageIdIndex: (imageIdIndex) =>
        this.stagesInitialViewReference
          ? this.stageImageIdIndex(imageIdIndex)
          : this.setImageIdIndex(imageIdIndex),
      turnToViewReference: (viewRef) =>
        !this.stagesInitialViewReference && this.turnToViewReference(viewRef),
      setViewState: (viewStatePatch) =>
        this.stagesInitialViewReference
          ? this.stageViewState(viewStatePatch)
          : this.setViewState(viewStatePatch),
    });
    const renderer = isWebGLUnavailable()
      ? vtkRenderer.newInstance()
      : renderingEngineCache.get(this.renderingEngineId)?.getRenderer(this.id);

    if (!renderer) {
      throw new Error(
        '[PlanarViewport] No renderer available. Ensure WebGL is supported and the rendering engine has been properly initialized.'
      );
    }

    this.element.style.position = this.element.style.position || 'relative';
    this.element.style.overflow = 'hidden';
    this.element.style.background = this.element.style.background || '#000';
    const vtkCanvas = args.canvas;
    const viewportElement = this.element.querySelector(
      '.viewport-element'
    ) as HTMLDivElement | null;

    this.restoreLayerStyles = keepInlineStyles([
      [this.element, ['isolation']],
      [vtkCanvas, ['display']],
      [viewportElement, ['position', 'z-index', 'pointer-events']],
    ]);
    // Establish a stacking context on the viewport element so the cpuCanvas /
    // viewport-element z-index layering applied below stays contained. Because
    // this element is position:relative with z-index:auto it is not a stacking
    // context on its own, so the viewport-element's z-index:1 would otherwise
    // leak into the host's stacking context and paint the rendered canvas above
    // any overlays the host renders as siblings of this element (e.g. OHIF's
    // corner overlays / orientation markers). isolation keeps the element at the
    // same stack level relative to its siblings while containing its children.
    this.element.style.isolation = 'isolate';

    const cpuCanvas = document.createElement('canvas');
    cpuCanvas.style.display = 'none';
    cpuCanvas.style.height = '100%';
    cpuCanvas.style.inset = '0';
    cpuCanvas.style.pointerEvents = 'none';
    cpuCanvas.style.position = 'absolute';
    cpuCanvas.style.width = '100%';
    cpuCanvas.style.zIndex = '0';
    this.element.appendChild(cpuCanvas);
    this.cpuCanvas = cpuCanvas;

    if (viewportElement) {
      viewportElement.style.position =
        viewportElement.style.position || 'relative';
      viewportElement.style.zIndex = '1';
    }

    const cpuCanvasContext = cpuCanvas.getContext(
      '2d',
      CPU_CANVAS_CONTEXT_ATTRIBUTES
    );

    if (!cpuCanvasContext) {
      throw new Error('[PlanarViewport] Failed to initialize CPU canvas');
    }

    renderer.getActiveCamera().setParallelProjection(true);

    this.renderContext = {
      viewportId: this.id,
      renderingEngineId: this.renderingEngineId,
      type: 'planar',
      viewport: {
        element: this.element,
        getSourceDisplaySetId: () => this.mountedData.getSourceDisplaySetId(),
        invalidateResolvedView: () => this.clearResolvedViewCache(),
        notifyDefaultAppearanceOfNewImage: (displaySetId, previousDefaults) =>
          this.notifyDefaultAppearanceOfNewImage(
            displaySetId,
            previousDefaults
          ),
        notifySourceImagePlaced: () => {
          this.setNeedsRender();
          this.applyViewStateToVolumeOverlays();
        },
        whenSourceImageShown: (displaySetId) =>
          this.whenSourceImageShown(displaySetId),
        getViewState: () => this.getViewState(),
        isCurrentDisplaySetId: (displaySetId) =>
          this.getCurrentBinding()?.data.id === displaySetId,
        getOverlayActors: () =>
          this.mountedData.getProjectedActorEntries('overlay'),
        canDrawAcquiredFrames: (displaySetId) =>
          this.canDrawAcquiredFrames(displaySetId),
        updateRenderingPipeline: () => this.updateRenderingPipeline(),
        refreshRenderPlan: (displaySetId) =>
          this.updateRenderPlan(displaySetId),
      },
      renderPath: {
        renderMode: PlanarRenderModeId.VTK_FRAME,
      },
      view: {},
      display: {
        requestRender: () => {
          this.requestRenderingEngineRender();
        },
        scheduleBeforeRender: (task) => this.scheduleBeforeRender(task),
        drawWithoutShowing: () => this.drawWithoutShowing(),
        renderNow: () => {
          this.render();
        },
        setNeedsRender: () => {
          this.setNeedsRender();
        },
        markRendered: () => {
          this.drewOutsideEngine = true;
        },
        activateRenderMode: (renderMode: PlanarEffectiveRenderMode) => {
          // A mount can end after the viewport gave its element back.
          if (this.isDestroyed) {
            return;
          }

          this.carryPictureOver(renderMode);
          this.renderContext.renderPath.renderMode = renderMode;
          this.setRenderModeVisibility(renderMode, cpuCanvas, vtkCanvas);
        },
      },
      cpu: {
        canvas: cpuCanvas,
        getSourceFrameData: () => this.getImageData() as CPUIImageData,
        composition: {
          clearedRenderPassId: -1,
          renderPassId: 0,
        },
        getBackground: () => this.defaultOptions?.background,
        context: cpuCanvasContext,
      },
      vtk: {
        renderer,
        canvas: vtkCanvas,
        // resize() sizes this canvas immediately on both backends. The VTK
        // canvas can still show the preceding frame until the copy finishes.
        // A detached element has no box. Keep the last usable VTK grid
        // until the element has a measured size again.
        get rasterSize() {
          return cpuCanvas.width && cpuCanvas.height ? cpuCanvas : vtkCanvas;
        },
      },
    };
    const stopCpu = watchCanvas(cpuCanvas, () => {
      if (this.getCanvas() === cpuCanvas) {
        this.render();
      }
    });
    const stopVtk = watchCanvas(vtkCanvas, () => {
      if (this.getCanvas() === vtkCanvas) {
        this.render();
      }
    });
    this.stopWatchingCanvases = () => {
      stopCpu();
      stopVtk();
    };
    const { displayArea } = this.defaultOptions;

    this.initialDisplayArea = displayArea?.storeAsInitialCamera
      ? cloneDisplayArea(displayArea)
      : undefined;
    this.viewState = normalizePlanarViewState({
      ...createDefaultPlanarViewState(),
      ...withDisplayAreaFraming({ displayArea: cloneDisplayArea(displayArea) }),
      orientation: this.resolveRequestedOrientation(),
    });
    this.setRenderModeVisibility(
      PlanarRenderModeId.VTK_FRAME,
      cpuCanvas,
      vtkCanvas
    );

    this.element.setAttribute('data-viewport-uid', this.id);
    this.element.setAttribute(
      'data-rendering-engine-uid',
      this.renderingEngineId
    );
    eventTarget.addEventListener(
      Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
      this.onVolumeDimensionGroupChanged
    );
    eventTarget.addEventListener(
      Events.IMAGE_VOLUME_LOADING_COMPLETED,
      this.onVolumeLoaded
    );
    eventTarget.addEventListener(
      Events.VOLUME_TEXTURE_LIMITS_CHANGED,
      this.checkTextureRoom
    );
    this.resize();
  }

  // ====================================================================
  // Public API -- data
  // ====================================================================

  /**
   * Replaces all mounted planar display sets with the provided ones. The first
   * entry is mounted as the source binding; subsequent entries default to the
   * overlay role unless they specify one explicitly.
   *
   * @param entries - Display sets to mount, each with its own options for
   * orientation and binding role resolution.
   */
  async setDisplaySets(
    ...entries: Array<{ displaySetId: string; options?: PlanarMountOptions }>
  ): Promise<void> {
    for (const { options } of entries) {
      validateTextureMode(options?.textureMode);
      resolveSlabThickness(options?.appearance?.slabThickness);
    }
    await this.mountDisplaySets(entries);
  }

  /**
   * Mounts display sets as `setDisplaySets` does, then fires
   * DISPLAY_SETS_CHANGED. A call that a newer one stops, or that rejects,
   * fires nothing.
   *
   * The data of every entry is loaded before the shown display sets go, the
   * source first. An overlay of other images takes its own volume whatever
   * the path of the source (`drawsFromOwnVolume`). So an
   * entry without data rejects and leaves the shown scene as it was, as the
   * legacy `setVolumes` did for a volume that was not in the cache. A loaded
   * volume that leaves the cache before the shown display sets go rejects the
   * call there too, as the cache deletes its image data. The mount then takes
   * that data, and that render path decision when its inputs are the same,
   * so a stack loads its first image once. The newest call holds
   * the draws of a CPU path from its start to its end, also while the shown
   * scene waits for the loads, and a commit holds them while it runs. When
   * both have ended, also when a call rejects, the viewport draws once when
   * a draw was asked for meanwhile.
   *
   * A newer call, or a `destroy`, stops an older one while the older one
   * loads; a pending `addDisplaySet` ends at its start. Once a call
   * has loaded, its commit (the removal of the shown display sets and the
   * mounts) runs to its end, and a newer call waits for it before it removes
   * anything. So a listener of an event of the commit, as NEW_IMAGE, that
   * starts a call that rejects leaves the complete new scene, and the commit
   * fires DISPLAY_SETS_CHANGED.
   */
  private async mountDisplaySets(
    entries: Array<{ displaySetId: string; options?: PlanarMountOptions }>
  ): Promise<void> {
    const requestId = ++this.setDataRequestId;

    this.startSetDisplaySets();

    const signal = this.getSetDisplaySetsSignal();
    const isStale = () => requestId !== this.setDataRequestId || signal.aborted;
    const mounts: Array<{
      displaySetId: string;
      options: PlanarMountOptions;
    }> = entries.map(({ displaySetId, options = {} }, index) => ({
      displaySetId,
      options: {
        ...options,
        role: options.role ?? (index === 0 ? 'source' : 'overlay'),
      },
    }));

    this.mountCpuDrawHoldRequestId = requestId;

    try {
      const loaded: PlanarDataLoad[] = [];
      const sourceIndex = mounts.findIndex(
        ({ options }) => options.role === 'source'
      );

      for (const index of getSourceFirstOrder(mounts.length, sourceIndex)) {
        const { displaySetId, options } = mounts[index];
        const load = await this.loadPlanarData(displaySetId, options, {
          descriptor: overlayDescriptor(
            displaySetId,
            entries[index].options ?? options,
            options.role
          ),
        }).catch((error) => {
          // Nobody waits for the data of a call that a newer one or a destroy
          // stopped, as when the study left the cache with its viewport.
          if (!isStale()) {
            throw error;
          }
        });

        if (!load || isStale()) {
          return;
        }

        loaded[index] = load;
      }

      if (this.mountCommit) {
        await this.mountCommit.catch(() => undefined);

        if (isStale()) {
          return;
        }
      }

      // The scene before stays until here.
      announceViewChange(this);

      if (isStale()) {
        return;
      }

      const removedIndex = loaded.findIndex(isRemovedVolume);

      if (removedIndex !== -1) {
        throw new Error(
          `[PlanarViewport] The volume of ${mounts[removedIndex].displaySetId} left the cache while setDisplaySets loaded`
        );
      }

      const commit = this.commitDisplaySets(mounts, loaded);

      this.mountCommit = commit;

      try {
        await commit;
      } finally {
        if (this.mountCommit === commit) {
          this.mountCommit = undefined;
        }
      }
    } finally {
      this.releaseMountCpuDrawHold(requestId);
    }

    this.triggerDisplaySetsChanged(
      entries.map(({ displaySetId }) => displaySetId)
    );
  }

  /**
   * The commit of `mountDisplaySets`: removes the shown display sets and
   * mounts the new ones with the data that the call loaded, a stack with the
   * best stage of its image that came meanwhile (`addDisplaySetInternal`).
   * A newer call does not stop it.
   */
  private async commitDisplaySets(
    mounts: Array<{ displaySetId: string; options: PlanarMountOptions }>,
    loaded: PlanarDataLoad[]
  ): Promise<void> {
    this.clearResolvedViewCache();
    this.replacesDisplaySets = true;

    try {
      this.removeReplaceableData(mounts, loaded);

      for (const [index, { displaySetId, options }] of mounts.entries()) {
        await this.addDisplaySetInternal(displaySetId, options, loaded[index]);
      }
    } finally {
      this.replacesDisplaySets = false;
      this.clearLastPicture();
    }
  }

  /**
   * Adds a single logical planar display set. Without a `role` it mounts
   * with the role of the base rule (`resolveAddRole`): the source on a
   * viewport that shows nothing, an overlay on any other. Calls that race
   * mount in call order; a `setDisplaySets` that starts while it loads ends
   * it, and it binds nothing (`queueAddDisplaySet`).
   *
   * @param displaySetId - Logical display set id to add.
   * @param options - Semantic orientation and binding options. The render path
   * is inferred from the registered dataset and viewport configuration.
   */
  async addDisplaySet(
    displaySetId: string,
    options: PlanarMountOptions = {}
  ): Promise<void> {
    validateTextureMode(options.textureMode);
    return this.queueAddDisplaySet(displaySetId, async (isSuperseded) => {
      const role = this.resolveAddRole(displaySetId, options.role);
      const descriptor = overlayDescriptor(displaySetId, options, role);
      if (descriptor && this.bindings.get(displaySetId)?.role === 'source') {
        throw new Error(
          'A segmentation overlay cannot replace the source display set'
        );
      }
      const added = await this.addDisplaySetInternal(
        displaySetId,
        {
          ...options,
          role,
        },
        undefined,
        isSuperseded,
        false,
        descriptor
      );

      this.clearResolvedViewCache();

      if (added) {
        this.triggerDisplaySetsChanged([displaySetId]);
      }
    });
  }

  /**
   * Mounts a display set. With `loaded`, what `setDisplaySets` loaded for it,
   * it takes the best stage of the image of a stack that the cache has, after
   * its last wait and in the same task as the render path that listens for
   * the later stages, so no stage comes between the two. Gives whether the
   * display set was bound.
   *
   * What the mount read and chose (`PlanarMountedDisplaySet`) and the
   * appearance of the mount option `appearance` are in place before the
   * bind, so the first draw has them. An overlay of other images takes its
   * own volume whatever the path of the source (`drawsFromOwnVolume`). The
   * mount fires
   * `DISPLAY_SET_APPEARANCE_CHANGED` once, with cause `'mount'`. A source
   * that comes after its overlays in one `setDisplaySets` call gives them
   * its slice once it is bound. A mount that `shouldIgnore` tells, after its
   * load, is stale binds nothing and gives false.
   */
  private async addDisplaySetInternal(
    displaySetId: string,
    options: PlanarMountOptions = {},
    loaded?: PlanarDataLoad,
    shouldIgnore?: () => boolean,
    deferRender = false,
    descriptor?: PlanarDisplaySetDescriptor
  ): Promise<boolean> {
    warnOfMountMode(options);

    const role = this.mountedData.resolveBindingRole(options);
    const resolvedOptions: PlanarMountOptions = {
      ...options,
      role,
    };
    const planarLoad = await this.loadPlanarData(
      displaySetId,
      resolvedOptions,
      { loaded, descriptor }
    );
    if (shouldIgnore?.() || this.isDestroyed) return false;
    const { dataSet, data, resolvedOrientation, selectedPath } = loaded
      ? withBestCachedImage(planarLoad)
      : planarLoad;

    if (role === 'source') {
      this.mountedData.promoteSourceDisplaySetId(displaySetId);
      this.applyLoadedPlanarViewState(resolvedOrientation, data, selectedPath);
    }

    const onVolumePath = isVolumeRenderMode(selectedPath.renderMode);
    if (!onVolumePath) {
      indexStackDimensionGroups(
        data.imageIds,
        dataSet.imageIds,
        getVolumeOrImageDisplaySet(displaySetId)?.imageIds
      );
    }
    const previousMount = this.mountedDisplaySets.get(displaySetId);
    const restoreAppearance = this.stageMountedAppearance(
      displaySetId,
      { visible: true },
      options.appearance
    );
    let added = false;

    const candidate = {
      descriptor: dataSet,
      onVolumePath,
      requestedVolumeId: resolvedOptions.volumeId,
      options: getMountedOptions(resolvedOptions, onVolumePath, data.volumeId),
    };
    this.mountedDisplaySets.set(displaySetId, candidate);
    this.volumeMoves.delete(displaySetId);
    this.warnedOfNoVolume.delete(displaySetId);
    this.pendingInitialViewReference =
      role === 'source' && options.initialViewReference
        ? { displaySetId, viewRef: options.initialViewReference }
        : undefined;

    try {
      added = await this.addLoadedData(
        displaySetId,
        data,
        {
          renderMode: selectedPath.renderMode,
          role,
          deferRender,
        },
        shouldIgnore
      );
    } finally {
      this.pendingInitialViewReference = undefined;

      if (
        !added &&
        this.mountedDisplaySets.get(displaySetId) === candidate &&
        !this.isDestroyed
      ) {
        restoreAppearance();
        this.restoreMountedDisplaySet(displaySetId, previousMount);
      }
    }

    if (!added) {
      return false;
    }

    this.clearResolvedViewCache();
    this.updateRenderPlan(displaySetId, selectedPath);
    this.moveUnavailableLayers();

    if (role === 'source' && this.bindings.size > 1) {
      this.updateBindingsCameraState();
    }

    this.applyMountedAppearance(displaySetId);

    if (role === 'source') {
      // Emit an initial CAMERA_MODIFIED for the source binding only, mirroring
      // legacy StackViewport's first-image triggerCameraEvent. Overlays and
      // orientation markers paint their first frame off this event. Trigger the
      // event directly rather than routing through modified() to avoid a
      // redundant render (addLoadedData already rendered).
      this.triggerCameraModifiedEvent(this.getCameraForEvent(), 'mount');
    }

    return true;
  }

  /**
   * Moves the source that mounts now to its `initialViewReference`, once its
   * binding is in place and before the binding gets the view state, so its
   * first draw and its first NEW_IMAGE are of that view.
   */
  protected override beforeFirstViewState(displaySetId: string): void {
    // An image added after a segmentation takes a position beneath it. Update
    // the depth of existing masks before drawing the new combination.
    if (
      this.getDisplaySetRole(displaySetId) === 'overlay' &&
      !this.isSegmentationOverlayBinding(displaySetId)
    ) {
      for (const [id, binding] of this.bindings) {
        if (this.isSegmentationOverlayBinding(id)) {
          binding.applyViewState(this.viewState);
        }
      }
    }
    const pending = this.pendingInitialViewReference;

    if (pending?.displaySetId !== displaySetId) {
      return;
    }

    this.pendingInitialViewReference = undefined;
    this.applyInitialViewReference(pending.viewRef);
  }

  /**
   * Applies a view reference as `setViewReference` does, writing the view
   * state it gives without a draw or an event. A reference that the mount
   * cannot show with navigation is ignored with a warning.
   */
  private applyInitialViewReference(viewRef: ViewReference): void {
    if (!this.isReferenceViewable(viewRef, { withNavigation: true })) {
      log.warn(
        '[PlanarViewport] The initialViewReference of the mount is not viewable in this viewport, so the mount shows its default slice',
        viewRef
      );
      return;
    }

    this.stagesInitialViewReference = true;

    try {
      this.viewReferences.setViewReference(viewRef);
    } finally {
      this.stagesInitialViewReference = false;
    }
  }

  /** Writes a view state patch with no draw and no event. */
  private stageViewState(viewStatePatch: Partial<PlanarViewState>): void {
    this.clearResolvedViewCache();
    this.viewState = this.normalizeViewState({
      ...this.viewState,
      ...viewStatePatch,
    });
  }

  /** Writes the image of a stack into the view state, with no load. */
  private stageImageIdIndex(imageIdIndex: number): Promise<string> {
    this.stageViewState({ slice: { kind: 'stackIndex', imageIdIndex } });

    return Promise.resolve(this.getImageIds()[imageIdIndex]);
  }

  /**
   * The display sets that the viewport shows, in mount order, each with the
   * options of its mount: the options that it was given, without
   * `appearance` (applied once, at the mount), with the role that it has now
   * and, on the volume path, the id of the volume that it shows. Mounting
   * them on another planar viewport mounts the same data by the same rule,
   * so a mount of another volume of a display set keeps that volume. The
   * options do not say whether the library moved a display set from its
   * images to the volume after its mount: `getRenderPlan()` says how each is
   * drawn now. A copy shows the same picture either way.
   */
  override getDisplaySets(options?: { includeSegmentations?: boolean }): Array<{
    displaySetId: string;
    options: PlanarMountOptions;
  }> {
    return this.displaySetBindings(options).map(([displaySetId, binding]) => {
      const mounted = this.mountedDisplaySets.get(displaySetId);
      const snapshot: OverlayOptions = {
        ...mounted?.options,
        role: binding.role,
      };
      const descriptor = mounted?.descriptor;
      if (binding.role === 'overlay' && descriptor) {
        if (descriptor.image) {
          // A scroll changes the current image, not the identity or public
          // options of its display set. Keep live data out of comparisons.
          Object.defineProperty(snapshot, localImage, {
            value: { id: displaySetId, descriptor },
          });
        } else if (
          descriptor.reference?.kind === 'segmentation' &&
          snapshot.volumeId
        ) {
          snapshot.segmentationOverlay = { ...descriptor.reference };
        }
      }
      return { displaySetId, options: snapshot };
    });
  }

  /**
   * The render plan of this viewport: for each mounted layer (display set),
   * source first, how one plane of it is read (`reslice`), the thickness of
   * its slab (`slab`), what draws it (`draw`), the render backend that draws
   * it (`backend`) and the reason of the decision, when there is one. It is
   * the one public way to ask how a layer is drawn: the entry of an actor is
   * the layer whose `displaySetId` is the `displaySetId` of its `ActorEntry`.
   * It reads what the last decision stored, the appearance that the layer
   * draws and the plane of the view, so it costs next to nothing.
   * `Events.RENDER_PLAN_CHANGED` fires when an entry changes, also when only
   * its `reslice` or its `slab` does (a turn to another plane, a new slab
   * thickness).
   */
  getRenderPlan(): RenderPlanLayer[] {
    const source = this.getCurrentBinding();
    const plan: RenderPlanLayer[] = [];

    for (const [displaySetId, binding] of this.bindings) {
      const layer = this.getRenderPlanLayer(displaySetId);

      if (!layer) {
        continue;
      }

      if (binding === source) {
        plan.unshift(layer);
      } else {
        plan.push(layer);
      }
    }

    return plan;
  }

  /**
   * The render plan entry of one mounted display set. A layer drawn from a
   * volume is read with its volume, the slab that it draws (the slab that it
   * keeps while a remount for a new slab is pending, else the slab of its
   * appearance) and the plane of the view that the source draws.
   */
  private getRenderPlanLayer(
    displaySetId: string
  ): RenderPlanLayer | undefined {
    const binding = this.bindings.get(displaySetId);

    if (!binding || !this.renderPlanReasonByDisplaySetId.has(displaySetId)) {
      return;
    }

    const { rendering } = binding as {
      rendering: {
        renderMode: PlanarEffectiveRenderMode;
        slabTooLarge?: boolean;
        imageVolume?: IImageVolume;
        sliceSourceGrid?: Pick<IImageVolume, 'direction' | 'spacing'>;
      };
    };
    const grid = rendering.imageVolume ?? rendering.sliceSourceGrid;
    const drawnSlab =
      this.withheldSlabByBinding.get(binding) ??
      this.getAppliedAppearance(displaySetId);

    return createRenderPlanLayer(
      displaySetId,
      binding.role,
      rendering.renderMode,
      rendering.slabTooLarge
        ? 'slabTooLarge'
        : this.renderPlanReasonByDisplaySetId.get(displaySetId),
      grid && {
        volume: grid,
        preparedFrame: !!rendering.sliceSourceGrid,
        slabThickness: drawnSlab?.slabThickness,
        viewPlaneNormal: (
          this.renderContext.view.activeSourceICamera ??
          this.getResolvedView()?.toICamera()
        )?.viewPlaneNormal,
      }
    );
  }

  /**
   * Stores the reason of the decision behind the mounted render mode of a
   * display set, when a decision is given, and fires `RENDER_PLAN_CHANGED` on
   * the element and on the event target when its entry differs from the
   * entry of the last event.
   */
  private updateRenderPlan(
    displaySetId: string,
    decision?: { reason?: RenderPlanReason }
  ): void {
    if (decision) {
      this.renderPlanReasonByDisplaySetId.set(displaySetId, decision.reason);
    }

    const previous = this.renderPlanByDisplaySetId.get(displaySetId);
    const current = this.getRenderPlanLayer(displaySetId);

    if (!current || isSameRenderPlanLayer(previous, current)) {
      return;
    }

    this.renderPlanByDisplaySetId.set(displaySetId, current);

    const detail: RenderPlanChangedEventDetail = {
      renderingEngineId: this.renderingEngineId,
      viewportId: this.id,
      displaySetId,
      previous,
      current,
      reason: current.reason,
    };

    triggerEvent(this.element, Events.RENDER_PLAN_CHANGED, detail);
    triggerEvent(eventTarget, Events.RENDER_PLAN_CHANGED, detail);
  }

  /**
   * Removes a dataset binding and clears the active data id when the
   * removed dataset was active.
   */
  protected override removeDisplaySetBinding(displaySetId: string): void {
    this.clearResolvedViewCache();
    this.mountedDisplaySets.delete(displaySetId);
    this.volumeMoves.delete(displaySetId);
    this.warnedOfNoVolume.delete(displaySetId);
    this.lastRenderPathErrorByDisplaySetId.delete(displaySetId);
    this.renderPlanReasonByDisplaySetId.delete(displaySetId);
    this.renderPlanByDisplaySetId.delete(displaySetId);
    this.endGpuSlabHold(displaySetId);
    super.removeDisplaySetBinding(displaySetId);
    this.mountedData.handleRemovedData(displaySetId);

    if (!this.isDestroyed && this.getCurrentBinding()) {
      this.updateBindingsCameraState();
    }
  }

  // ====================================================================
  // Public API -- actors (legacy interop)
  // ====================================================================

  /**
   * Returns all actor entries, with the source actor first and overlays after.
   */
  getActors(): ActorEntry[] {
    return this.mountedData.getActors();
  }

  /**
   * Returns the primary actor entry for the viewport.
   */
  getDefaultActor(): ActorEntry | undefined {
    return this.getDefaultActorEntry();
  }

  /**
   * The default actor entry of `getDefaultActor`, `getImageActor()` and
   * `getDefaultImageData`. It is the volume slice entry, also while the
   * acquired frame shows (`showsAcquiredFrame` of the source rendering): the
   * volume data is at full resolution, and only its GPU texture is reduced.
   */
  private getDefaultActorEntry(): ActorEntry | undefined {
    return this.mountedData.getDefaultActor();
  }

  /**
   * Retrieves an image actor from the viewport actors. Mirrors the legacy
   * Viewport.getImageActor so VOI/colorbar tooling that depends on it keeps
   * working on native PLANAR viewports. CPU render paths (e.g. CPU stack
   * slice rendering) have no VTK image actor, so this returns null there and
   * callers fall back to a default range instead of throwing.
   *
   * @param volumeId - Optional id of the volume whose image actor is wanted.
   * @returns The image actor if present, otherwise null.
   */
  getImageActor(volumeId?: string): ImageActor | null {
    const actorEntries = this.getActors();

    let actorEntry = this.getDefaultActorEntry();
    if (volumeId) {
      // Match by actor referencedId first (e.g. the prefixed volume id
      // "cornerstoneStreamingImageVolume:<uid>"). VOI/colorbar tooling, however,
      // identifies a layer by its display-set id (the appearance displaySetId, a bare
      // uid), which is not the referencedId. Fall back to resolving that displaySetId
      // through the binding so a fused viewport's per-layer colorbar reads the
      // correct actor (e.g. the PT layer) instead of defaulting to the source.
      actorEntry =
        actorEntries.find((a) => a.referencedId === volumeId) ??
        this.mountedData.getActorForDisplaySetId(volumeId);
    }

    if (!actorEntry || !isImageActor(actorEntry)) {
      return null;
    }

    return actorEntry.actor as ImageActor;
  }

  /**
   * Returns the vtk image data backing the default image actor, mirroring the
   * legacy `Viewport.getDefaultImageData`. Tools (e.g. the ONNX auto-pilot
   * segmentation controller) call this directly on the viewport; native
   * PLANAR viewports previously threw
   * `getDefaultImageData is not a function`.
   *
   * A volume sampled for the slice (`vtkCpuSlice`, or on the CPU) gives
   * the image data of the volume. A stack drawn on the CPU has no vtk image
   * data: it gives the image data of the image on display
   * (`getImageData().imageData`), which has `worldToIndex` and
   * `indexToWorld` as well. Undefined while nothing is shown.
   */
  getDefaultImageData() {
    const rendering = this.getCurrentPlanarRendering();

    if (
      rendering?.renderMode === PlanarRenderModeId.VTK_CPU_SLICE ||
      rendering?.renderMode === PlanarRenderModeId.CANVAS_CPU_SLICE
    ) {
      return rendering.imageVolume.imageData;
    }

    if (rendering?.renderMode === PlanarRenderModeId.CANVAS_FRAME) {
      return this.getImageData()?.imageData;
    }

    return this.getImageActor()?.getMapper().getInputData();
  }

  /**
   * Renders a single image object by setting it as a one-image stack.
   */
  renderImageObject(image: IImage): Promise<void> {
    this.temporaryImage?.release();
    const registration = registerTemporaryDisplaySet(
      `image-object:${this.id}:${imageIdToURI(image.imageId)}`,
      { image, imageIds: [image.imageId] }
    );
    this.temporaryImage = registration;
    return this.setDisplaySets({
      displaySetId: registration.id,
      options: { orientation: this.resolveRequestedOrientation() },
    }).catch((error) => {
      registration.release();
      if (this.temporaryImage === registration) this.temporaryImage = undefined;
      throw error;
    });
  }

  /**
   * The render passes of the sharpening and the smoothing of the source
   * display set, as the legacy viewport gives them for the same numbers. The
   * rendering engine draws the frame through them while the source draws on
   * the GPU. Null when both are 0, or while the source draws on the CPU,
   * where `render` applies them to the canvas instead.
   *
   * @returns The render passes, or null.
   */
  getRenderPasses(): ReturnType<typeof createSharpeningSmoothingRenderPasses> {
    const binding = this.getCurrentBinding();

    if (
      !binding ||
      getRenderSurfaceForRenderMode(
        this.getCurrentPlanarRendering()?.renderMode
      ) === 'cpu'
    ) {
      return null;
    }

    try {
      return createSharpeningSmoothingRenderPasses(
        this.getDisplaySetAppearance(binding.data.id) || {}
      );
    } catch (error) {
      log.warn('Failed to create custom render passes:', error);

      return null;
    }
  }

  /**
   * Returns the active canvas element (CPU or VTK) based on render mode.
   */
  getCanvas(): HTMLCanvasElement {
    const rendering = this.getCurrentPlanarRendering();

    if (getRenderSurfaceForRenderMode(rendering?.renderMode) === 'cpu') {
      return this.renderContext.cpu.canvas;
    }

    return this.renderContext.vtk.canvas;
  }

  /**
   * Returns the vtk.js renderer of the viewport, in stack mode and in volume
   * mode. A prop of the application goes in with
   * `getRenderer().addActor(actor)` and out with
   * `getRenderer().removeActor(actor)`, each followed by `render()`. The
   * application keeps the prop: `getActors()` does not list it. Where the
   * slice is drawn on the GPU, the prop is drawn with it, in world
   * coordinates, behind the slice where it stands behind it. Where the slice
   * is drawn on the CPU, only a prop made of lines (an actor of poly data
   * with lines and no faces) is drawn, on the canvas of the viewport: in the
   * colour, the opacity and the line width of its property, and not behind
   * the slice. Any other prop does not show there.
   *
   * @returns The vtk.js renderer of the viewport.
   */
  getRenderer(): vtkRenderer {
    return this.renderContext.vtk.renderer;
  }

  /**
   * Keeps a widget of a tool under an id, as the 3D viewport does: the
   * OrientationMarkerTool keeps its vtk.js orientation marker widget here.
   * The rendering engine draws the renderer of each widget with the
   * viewport. A widget that follows the camera of `getRenderer()`, as the
   * orientation marker does, turns with the orientation of the view. The CPU
   * path does not draw it.
   *
   * @param widgetId - The id of the widget, the tool name for a tool.
   * @param widget - The widget.
   */
  addWidget(widgetId: string, widget: ViewportWidget): void {
    this.widgets.set(widgetId, widget);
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
   * Adds overlay images on top of the primary render path output, each as an
   * overlay display set. The id of an image is its `displaySetId`, else its
   * `representationUID`, else its image id. An image whose id is a display
   * set that the viewport shows replaces the image of that display set: the
   * display set stays, so `DISPLAY_SETS_CHANGED` does not fire. The labelmap
   * of a stack is drawn this way, one display set for each labelmap layer
   * whose image follows the slice; a new id fires the event once.
   *
   * An image that replaces one is at hand, so with no other mount before it in
   * the queue it is in place before the next frame, and the draws that are
   * asked for meanwhile become one draw with it. A tool that changes a layer
   * at the NEW_IMAGE of the source so never shows the layer of the slice
   * before over the new image.
   */
  async addImages(stackInputs: IStackInput[]): Promise<void> {
    const rendering = this.getCurrentPlanarRendering();
    const renderMode = rendering?.renderMode;

    // Overlay images mount on any registered image mode, and on volume modes
    // whose surface composites actors (the CPU volume path draws its slice
    // pixels directly and cannot host overlay actors).
    const supportsImageOverlays =
      isImageRenderMode(renderMode) ||
      (isVolumeRenderMode(renderMode) &&
        getRenderSurfaceForRenderMode(renderMode) !== 'cpu');

    if (!supportsImageOverlays) {
      return;
    }

    const holdsDraws =
      stackInputs.some(({ displaySetId }) => this.bindings.has(displaySetId)) &&
      this.getQueuedMountCount() === this.heldLayerImages;

    if (holdsDraws) {
      this.remountRenderHolds += 1;
      this.heldLayerImages += stackInputs.length;
    }

    try {
      await this.queueOverlayImages(stackInputs);
      if (!this.isDestroyed) this.render();
    } finally {
      if (holdsDraws) {
        this.heldLayerImages -= stackInputs.length;
        this.releaseRemountRenderHold();
      }
    }
  }

  /** Mounts the images of `addImages`, each after the mounts before it. */
  private async queueOverlayImages(stackInputs: IStackInput[]): Promise<void> {
    // Capture the descriptors before queueing. A representation UID can
    // legitimately refer to different slices in two viewports.
    await Promise.all(
      stackInputs.map((stackInput) => {
        const image = this.resolveStackInputImage(stackInput);
        if (!image) return;
        const reference = {
          ...this.resolveOverlayReference(stackInput, image),
        };
        const displaySetId = this.resolveOverlayDisplaySetId(
          stackInput,
          image,
          reference
        );
        const { imageId, callback } = stackInput;
        const descriptor: PlanarDisplaySetDescriptor = {
          image,
          imageData:
            stackInput.imageData as PlanarDisplaySetDescriptor['imageData'],
          imageIds: [imageId],
          reference,
          useWorldCoordinateImageData:
            stackInput.useWorldCoordinateImageData === true,
        };
        const request = Symbol();
        this.overlayImageRequests.set(displaySetId, request);
        return this.queueAddDisplaySet(displaySetId, async (superseded) => {
          // The mount of another source, or a scroll, can come first.
          const stale = () =>
            superseded() ||
            this.overlayImageRequests.get(displaySetId) !== request ||
            (stackInput.sourceImageId !== undefined &&
              stackInput.sourceImageId !== this.getCurrentImageId());
          if (stale()) return;
          const existing = this.bindings.get(displaySetId);
          if (existing?.role === 'source')
            throw new Error(
              'An image overlay cannot replace the source display set'
            );
          const added = await this.addDisplaySetInternal(
            displaySetId,
            { role: 'overlay' },
            undefined,
            stale,
            // The callback styles a replacement before its first draw.
            !!existing && reference.kind === 'segmentation',
            descriptor
          );
          if (!added || stale()) return;
          const actorEntry =
            this.mountedData.getActorForDisplaySetId(displaySetId);
          if (callback && actorEntry)
            callback({ imageActor: actorEntry.actor as never, imageId });
          if (!existing && !stale())
            this.triggerDisplaySetsChanged([displaySetId]);
        }).finally(() => {
          if (this.overlayImageRequests.get(displaySetId) === request)
            this.overlayImageRequests.delete(displaySetId);
        });
      })
    );
  }

  /**
   * Returns image metadata for a given image object.
   */
  getImageDataMetadata(image: IImage) {
    return getImageDataMetadata(image);
  }

  // ====================================================================
  // Public API -- queries
  // ====================================================================

  /**
   * Returns the current image ids for the active planar dataset.
   *
   * @returns The image ids exposed by the active image or volume dataset.
   */
  getImageIds(): string[] {
    const planarData = this.getPlanarData();

    if (!planarData) {
      return [];
    }

    return planarData.imageVolume
      ? getShownVolume(planarData.imageVolume, this.viewState).imageIds
      : planarData.imageIds;
  }

  /**
   * The image of each slice, in the order of `getImageIds`. A dimension group
   * without an image of every slice has `undefined` there.
   */
  private getSliceImageIds(): (string | undefined)[] {
    const planarData = this.getPlanarData();

    return planarData?.imageVolume
      ? getShownSliceImageIds(planarData.imageVolume, this.viewState)
      : this.getImageIds();
  }

  /**
   * The id of the volume of the source, by the rule of `hasVolumeId`: the
   * volume that its slices are cut from, or, while its images are drawn as
   * they are, the volume of those images that the cache holds. Undefined
   * when the cache holds no volume of the images; nothing is made or loaded
   * to answer. With a `volumeId` in the specifier it is that id when a
   * mounted display set is that volume (`hasVolumeId`), and undefined
   * otherwise, as the legacy volume viewport.
   *
   * @returns The volume id of the source, if the cache holds one.
   */
  getVolumeId(
    viewRefSpecifier: ViewReferenceSpecifier = {}
  ): string | undefined {
    return this.viewReferences.getVolumeId(viewRefSpecifier);
  }

  /**
   * The ids of the volumes of the mounted display sets, each once, by the
   * rule of `hasVolumeId`: the volume of the source first, then those of the
   * overlays in mount order. A display set cut from its volume has that
   * volume; a display set whose images are drawn as they are has the volume
   * of its images once the cache holds it, so a CT drawn from its images
   * lists the CT volume that another viewport loaded. Nothing is made or
   * loaded to answer.
   *
   * The labelmap of a segmentation, an overlay whose descriptor has a
   * `reference` of kind `'segmentation'`, is left out: the list holds the
   * image volumes, such as the CT and the PT of a fusion. Pass
   * `{ includeSegmentations: true }` to have the labelmaps too. A labelmap
   * that the tools draw as images (`addImages`), as beside a slice cut on
   * the CPU, is a display set of one image with no volume in the cache, and
   * is in neither list.
   *
   * @param options - `includeSegmentations`: list the labelmap volumes too.
   * @returns The volume ids, the source first.
   */
  getVolumeIds(options: { includeSegmentations?: boolean } = {}): string[] {
    return this.mountedData.getVolumeIds(Boolean(options.includeSegmentations));
  }

  /**
   * The range of the values of the data of a display set, `[min, max]`: of
   * the source when no display set is given. It is read from the data, so it
   * is the same on every render path (GPU or CPU, frame, CPU slice or GPU
   * volume slice).
   *
   * - A display set drawn as a volume: the range of the whole volume, as its
   *   voxel manager knows it (`voxelManager.getRange()`). While the volume
   *   loads it is the range of the images that have arrived, so it can
   *   grow: read it again at `IMAGE_VOLUME_MODIFIED`. A dynamic volume gives
   *   the range of the dimension group of the volume.
   * - A display set drawn as images (stack mode): the range of the image on
   *   display, its `minPixelValue` and `maxPixelValue`; read it again at
   *   `NEW_IMAGE`.
   *
   * The values are those that the image loader gave for each image. Undefined
   * when the display set is not mounted, before the image on display or the
   * first image of the volume has arrived, and when the data gives no range.
   *
   * @param displaySetId - The display set; the source when not given.
   * @returns The range, or undefined.
   */
  getScalarRange(displaySetId?: string): [number, number] | undefined {
    return this.mountedData.getScalarRange(displaySetId);
  }

  /**
   * Whether the view shows the data in the plane it was acquired in. A
   * stack shows its images: true. A volume: true when the view plane normal
   * shows the acquisition plane of the source volume, by
   * `utilities.isAcquisitionPlaneNormal`, the rule by which the viewport draws
   * the acquired frames; so an axial view of an axial series is in its
   * acquisition plane, a sagittal reformat or an oblique plane of it is not.
   * False with nothing mounted.
   *
   * @returns Whether the view is in the acquisition plane.
   */
  isInAcquisitionPlane(): boolean {
    const mode = readContentMode(this);

    if (mode !== 'volume') {
      return mode === 'stack';
    }

    const imageVolume = this.mountedData.getImageVolume();
    const { viewPlaneNormal } = this.getViewReference();

    return Boolean(
      imageVolume &&
        viewPlaneNormal &&
        isAcquisitionPlaneNormal(imageVolume, viewPlaneNormal)
    );
  }

  getSourceDisplaySetId(): string | undefined {
    return this.mountedData.getSourceDisplaySetId();
  }

  /**
   * The planar family can show a lossy stack image or reduced volume data
   * (GENVIEW-FIDELITY-8), so it reports fidelity before it mounts data.
   */
  override canReportFidelity(): boolean {
    return true;
  }

  /**
   * How the viewport draws a display set, for the library itself
   * (`readContentMode` of `internal/viewportContentMode`; `getCurrentMode` at
   * run time, in no declaration): `stack` while it is drawn from its images,
   * `volume` while it is cut from its volume, by the render mode of its
   * binding, and `empty` when the viewport does not show it. The source
   * when no display set is given. The render plan does not say this: a
   * volume in the plane of its images reads `reslice: 'none'` as its images
   * do. The tools read it to cut a labelmap the way the source is drawn, and
   * for the timing of a cine.
   *
   * @param displaySetId - The display set; the source when not given.
   */
  [CONTENT_MODE_MEMBER](displaySetId?: string): ViewportContentMode {
    const binding =
      displaySetId === undefined
        ? this.getSourceBinding()
        : this.getBinding(displaySetId);

    if (!binding) {
      return 'empty';
    }

    const renderMode = binding.rendering.renderMode;

    if (isVolumeRenderMode(renderMode)) {
      return 'volume';
    }

    if (isImageRenderMode(renderMode)) {
      return 'stack';
    }

    // Render mode not yet resolved; fall back to bound-data inspection.
    return this.viewReferences.getDrawnVolumeId() ? 'volume' : 'stack';
  }

  /**
   * Whether a change of the appearance of a display set fires
   * `DISPLAY_SET_APPEARANCE_CHANGED`: not for the labelmap of a
   * segmentation, whose look the segmentation style owns. The legacy
   * viewports fired no VOI event for a labelmap either.
   */
  protected override firesAppearanceEvents(displaySetId: string): boolean {
    const binding = this.getBinding(displaySetId);

    return (
      !this.suppressEvents &&
      !!binding &&
      !isSegmentationOverlayData(binding.data as LoadedData<PlanarPayload>, {
        renderMode: binding.rendering.renderMode,
        role: binding.role,
      })
    );
  }

  /**
   * Fires `DISPLAY_SET_APPEARANCE_CHANGED` once with cause `'default'` when
   * a new image of a stack, or the canonical middle image of a volume that
   * arrived after the mount, changed the window, the invert or the VOI LUT
   * function on display: the key is not set for the display set, and the
   * default now is another than in `previousDefaults`, those before. A key
   * that is set stays on display, so nothing fires for it, and nothing fires
   * for the window of an image without one (no range, or a range whose upper
   * end is below its lower end).
   */
  private notifyDefaultAppearanceOfNewImage(
    displaySetId: string,
    previousDefaults: Pick<
      PlanarDisplaySetAppearance,
      'voiRange' | 'invert' | 'voiLUTFunction'
    >
  ): void {
    const defaults = this.getDefaultDisplaySetAppearance(displaySetId);
    const overrides = this.getAppearanceState(displaySetId) ?? {};
    const previous = {
      ...previousDefaults,
      invert: previousDefaults.invert ?? false,
    };
    const range = defaults.voiRange;
    const changedKeys = (['voiRange', 'invert', 'voiLUTFunction'] as const)
      .filter(
        (key) =>
          overrides[key] === undefined &&
          !deepEqual(defaults[key], previous[key])
      )
      .filter(
        (key) => key !== 'voiRange' || (range && range.upper >= range.lower)
      );

    if (changedKeys.length) {
      this.notifyAppearanceChanged(displaySetId, 'default', [...changedKeys]);
    }
  }

  /**
   * The volume that the appearance event of a display set names: the
   * volume that its binding draws, and none when the binding draws images.
   * The binding keeps what the mount drew, so a registration that names
   * another volume after the load does not count.
   */
  protected override getAppearanceEventVolumeId(
    displaySetId: string
  ): string | undefined {
    const binding = this.getBinding(displaySetId);

    if (!binding || isImageRenderMode(binding.rendering.renderMode)) {
      return undefined;
    }

    return (binding.data as LoadedData<PlanarPayload>).volumeId;
  }

  /**
   * The defaults that the effective appearance shows under the overrides:
   * visible, an opacity of 1, and the window, the invert (true for
   * MONOCHROME1) and the VOI LUT function of the data on display. A display
   * set drawn from its images takes them from the image on display; one
   * drawn from its volume takes them from the canonical middle image of the
   * volume, for every slice, plane and dimension group. The VOI LUT function
   * is undefined where the metadata has none.
   */
  protected override getDefaultDisplaySetAppearance(
    displaySetId: string
  ): Partial<PlanarDisplaySetAppearance> {
    return {
      opacity: 1,
      ...super.getDefaultDisplaySetAppearance(displaySetId),
      voiRange: this.getDefaultVOIRange(displaySetId),
      invert: this.getDefaultInvert(displaySetId) ?? false,
      voiLUTFunction: this.mountedData.getDefaultVOILUTFunction(displaySetId),
    };
  }

  /**
   * Returns the VOI function and whether a sequence is applied to the source
   * or a specific mounted display set. A volume ID is also accepted for 5.x callers.
   * Pass an appearance to evaluate it against the source defaults, independent
   * of the current appearance and any custom transfer function on the actor.
   */
  getVOILUTState(
    id?: string,
    appearance?: Partial<PlanarDisplaySetAppearance>
  ): VOILUTState | undefined {
    const displaySetId =
      id === undefined
        ? this.getSourceDisplaySetId()
        : this.getBinding(id)
          ? id
          : this.getDisplaySetIdForVolumeId(id);
    if (!displaySetId) {
      return;
    }
    const rendering = this.getBinding(displaySetId)?.rendering as
      | VOILUTDefaults
      | undefined;
    if (!rendering) return;
    if (appearance) {
      const { defaultVOILUT, defaultVOILUTFunction } = rendering;
      return readVOILUTState(
        { defaultVOILUT, defaultVOILUTFunction },
        appearance
      );
    }
    return readVOILUTState(
      rendering,
      this.getDisplaySetAppearance(displaySetId)
    );
  }

  getDefaultVOIRange(displaySetId?: string): VOIRange | undefined {
    return this.mountedData.getDefaultVOIRange(displaySetId);
  }

  /**
   * Whether a display set is drawn inverted when its appearance does not set
   * `invert`: true for MONOCHROME1 data. A display set drawn from its images
   * reads the image on display; one drawn from its volume reads the canonical
   * middle image of the volume. It is undefined for data that has no such
   * default, as the labelmap of a segmentation.
   *
   * @param displaySetId - Optional display set id; defaults to the active source.
   */
  getDefaultInvert(displaySetId?: string): boolean | undefined {
    return this.mountedData.getDefaultInvert(displaySetId);
  }

  /**
   * Returns the current slice index for stack-like and slice-like workflows.
   * On a stack it is the index that was asked for last, whose image can still
   * load or have failed; `getCurrentImageId` names the image on display.
   *
   * @returns The current zero-based image index.
   */
  getCurrentImageIdIndex(): number {
    return this.getActiveImageIdIndex();
  }

  /**
   * Returns the id of the image on display. While a stack loads the image of
   * a scroll, and after that load failed, it is the image shown before. In a
   * volume it is the image whose plane the view cuts along.
   *
   * @param viewRefSpecifier - Names another image: that of a `sliceIndex`, or
   * of the volume `volumeId`.
   * @returns The image id, or undefined when the view shows no single image.
   */
  getCurrentImageId(
    viewRefSpecifier: ViewReferenceSpecifier = {}
  ): string | undefined {
    return this.viewReferences.getCurrentImageId(viewRefSpecifier);
  }

  /**
   * Alias for `getCurrentImageIdIndex` used by legacy stack-style callers.
   *
   * @returns The current zero-based image index.
   */
  getSliceIndex(): number {
    return this.getActiveImageIdIndex();
  }

  /**
   * Returns the number of navigable slices for the current source data.
   *
   * For image/stack content this is the number of image ids; for volume-slice
   * content it is the slice count along the current view direction. This is the
   * native equivalent of the legacy stack/volume `getNumberOfSlices()` and is
   * what `csUtils.jumpToSlice`, scroll, and image-slice synchronizers rely on
   * for a `PLANAR` viewport.
   *
   * @returns The total slice count for the active source data.
   */
  getNumberOfSlices(): number {
    const imageCount = this.getImageIds().length;

    // No source data mounted: report zero navigable slices. Without this guard
    // getMaxImageIdIndex() falls back to 0 and the Math.max below would report a
    // phantom single slice for an empty viewport.
    if (!imageCount) {
      return 0;
    }

    // getMaxImageIdIndex() returns the view-direction slice count - 1 when the
    // volume-slice render path provides it (so a reformatted/oblique plane
    // reports its own slice count), and falls back to imageCount - 1 otherwise.
    // Use it directly: maxing against the acquisition imageCount over-reported
    // reformatted directions whose slice count is smaller than the acquisition
    // image count, pushing scroll/cine/jump past the real slice range. The
    // fallback keeps the stack / pre-binding count equal to imageCount.
    return this.getMaxImageIdIndex() + 1;
  }

  /**
   * Re-applies the calibrated pixel spacing for an image (CS-12). The
   * counterpart of `calibrateSpacing` of the 5.x stack viewport.
   *
   * The caller (the tools `calibrateImageSpacing` utility) first adds the calibration
   * to the `calibratedPixelSpacingMetadataProvider`; this method then re-renders and
   * emits `IMAGE_SPACING_CALIBRATED` so annotation tools invalidate their cached stats
   * and recompute lengths against the new calibration. The native data path reads
   * `calibration` fresh from `getImageData()` on every access (see
   * `buildPlanarImageData` -> `getImageDataMetadata` -> `buildMetadata`), so there is
   * no cached spacing to rebuild — the event + render are the whole job.
   *
   * Defining this method is also what makes `viewportSupportsStackCalibration` return
   * true for a native viewport, so `calibrateImageSpacing` routes here instead of
   * skipping the viewport (it has no legacy `setStack` to fall back to).
   *
   * @param imageId - the imageId whose calibration changed
   */
  public calibrateSpacing(imageId: string): void {
    this.render();

    const cpuImageData = this.getImageData() as CPUIImageData | undefined;
    const userCalibration = metaData.get('calibratedPixelSpacing', imageId) as
      | { scale?: number }
      | undefined;

    triggerEvent(this.element, Events.IMAGE_SPACING_CALIBRATED, {
      element: this.element,
      viewportId: this.id,
      renderingEngineId: this.renderingEngineId,
      imageId,
      calibration: cpuImageData?.calibration,
      imageData: cpuImageData?.imageData,
      worldToIndex: cpuImageData
        ? getPlanarWorldToIndexMatrix(cpuImageData)
        : undefined,
      scale: userCalibration?.scale,
    });
  }

  // ====================================================================
  // Public API -- camera & navigation
  // ====================================================================

  protected normalizeViewState(viewState: PlanarViewState): PlanarViewState {
    return normalizePlanarViewState(viewState);
  }

  /**
   * Merges partial Planar view-state updates into the viewport state.
   *
   * The flips apply first and the rotation after, about the normal of the
   * flipped view, as on the 5.x viewports. A patch that changes a flip and
   * has no `rotation` mirrors the picture on the screen, as the 5.x flip and
   * `setCamera` did: the rotation becomes 360 minus the rotation for each
   * flip that changes.
   *
   * A patch with a defined `displayArea` and none of `scale`, `scaleMode`,
   * `anchorWorld` and `anchorCanvas` shows the area as it is: scale `[1, 1]`,
   * the scale mode of the area (`fit` without one), centred. An explicit
   * field of the patch wins. `{ displayArea: undefined }` clears the area. A
   * display area with `storeAsInitialCamera: true` becomes the one that
   * `resetViewState` goes back to.
   *
   * An `orientation` that is not the plane of the images, on a source that
   * is drawn from its images, moves the source to the volume of its images
   * in place. The call is synchronous and the volume is not: the view state
   * holds the orientation when the call returns, the pane keeps the picture
   * that it shows, and it draws the new plane once
   * the volume is mounted (`RENDER_PLAN_CHANGED` tells). When the images
   * form no regular grid the orientation of the view state stays as it is,
   * with one warning.
   */
  public override setViewState(viewStatePatch: Partial<PlanarViewState>): void {
    this.announceViewState(() => viewStatePatch);

    if (this.isDestroyed) {
      return;
    }

    const previousDimensionGroup = this.getShownDimensionGroup();
    if (
      previousDimensionGroup &&
      viewStatePatch.dimensionGroupNumber !== undefined
    ) {
      validateDimensionGroup(
        viewStatePatch.dimensionGroupNumber,
        previousDimensionGroup.volume.numDimensionGroups
      );
    }
    const previousCamera = this.getResolvedCameraForEvent();

    if (viewStatePatch.displayArea?.storeAsInitialCamera) {
      this.initialDisplayArea = cloneDisplayArea(viewStatePatch.displayArea);
    }

    const next = {
      ...this.viewState,
      ...withDisplayAreaFraming(viewStatePatch),
    };

    if (!Object.prototype.hasOwnProperty.call(viewStatePatch, 'rotation')) {
      next.rotation = getPlanarRotationAfterFlips(this.viewState, next);
    }

    if (Object.prototype.hasOwnProperty.call(viewStatePatch, 'orientation')) {
      next.orientation = this.resolveNextOrientation(
        viewStatePatch.orientation
      );
    }

    const startsVolumeMove = this.volumeMovePassNeeded;
    const wasPinned = !!getOwnDimensionGroupNumber(
      this.viewState,
      previousDimensionGroup?.volume
    );

    if (startsVolumeMove) {
      this.remountRenderHolds += 1;
    }

    const normalized = this.normalizeViewState(next);
    const planeChanged = !deepEqual(
      this.viewState.orientation,
      normalized.orientation
    );

    if (
      planeChanged &&
      !Object.prototype.hasOwnProperty.call(viewStatePatch, 'slice')
    ) {
      normalized.slice = this.getSliceOfTurnedView(normalized);
    }

    // A restore may reapply identical coordinates. Still update the bindings
    // and draw, but avoid a second navigation event or a synchronizer loop.
    const changedKeys = Object.keys(viewStatePatch).filter(
      (key) => !deepEqual(this.viewState[key], normalized[key])
    );
    const changed = startsVolumeMove || changedKeys.length > 0;
    this.clearResolvedViewCache();
    this.viewState = normalized;
    this.modified(
      changed ? previousCamera : undefined,
      'slice' in viewStatePatch && changedKeys.every((key) => key === 'slice')
    );

    if (changedKeys.includes('dimensionGroupNumber')) {
      this.checkTextureRoom();
    }

    if (startsVolumeMove) {
      this.startRequestedVolumeMoves();
      this.releaseRemountRenderHold();
    } else if (planeChanged) {
      this.refreshVolumeRouting({ planeChanged: true });
    }

    if (
      this.getShownDimensionGroup()?.dimensionGroupNumber !==
        previousDimensionGroup?.dimensionGroupNumber ||
      wasPinned !==
        !!getOwnDimensionGroupNumber(
          this.viewState,
          previousDimensionGroup?.volume
        )
    ) {
      this.triggerDimensionGroupChangedEvent();
    }
  }

  /**
   * The slice of a view state whose orientation changed: its point, moved
   * onto a slice of the new plane (`getPointOfTurnedView`), as the 5.x volume
   * viewport placed the view after a turn. A source drawn from its images is
   * placed when it moves to its volume (`getViewStateOnVolumePath`).
   */
  private getSliceOfTurnedView({
    slice,
    orientation,
  }: PlanarViewState): PlanarViewState['slice'] {
    const rendering = this.getCurrentPlanarRendering();
    const imageVolume = isVolumeRenderMode(rendering?.renderMode)
      ? (rendering as PlanarVtkGpuVolumeSliceRendering).imageVolume
      : undefined;

    // The cache deletes the image data of a volume that it removes.
    if (
      slice?.kind !== 'volumePoint' ||
      !imageVolume?.imageData ||
      imageVolume.imageData.isDeleted?.()
    ) {
      return slice;
    }

    return {
      kind: 'volumePoint',
      sliceWorldPoint: getPointOfTurnedView(
        imageVolume,
        orientation,
        slice.sliceWorldPoint
      ),
    };
  }

  /**
   * The dynamic volume whose dimension group the viewport shows, and that
   * dimension group (`getShownDimensionGroupNumber`): the volume of the
   * source when it is dynamic, else the first dynamic volume of an overlay,
   * as the PET of a fusion. Undefined when the viewport shows no dynamic
   * volume; a display set drawn as images shows every image of every
   * dimension group, and no volume.
   */
  private getShownDimensionGroup():
    | { volume: IDynamicImageVolume; dimensionGroupNumber: number }
    | undefined {
    const bindings = [this.getCurrentBinding(), ...this.bindings.values()];

    for (const binding of bindings) {
      if (!binding || isImageRenderMode(binding.rendering?.renderMode)) {
        continue;
      }

      const volume = (binding.data as LoadedData<PlanarPayload>).imageVolume;
      const dimensionGroupNumber = getShownDimensionGroupNumber(
        this.viewState,
        volume
      );

      if (dimensionGroupNumber) {
        return {
          volume: volume as IDynamicImageVolume,
          dimensionGroupNumber,
        };
      }
    }
  }

  /**
   * Fires {@link Events.VIEWPORT_DIMENSION_GROUP_CHANGED} on the element of
   * the viewport and on the event target with the dimension group that the
   * viewport shows now, unless the viewport was made with the
   * `suppressEvents` option.
   */
  private triggerDimensionGroupChangedEvent(): void {
    const shown = this.getShownDimensionGroup();

    if (!shown || this.defaultOptions.suppressEvents) {
      return;
    }

    notifyDimensionGroup(this, shown.volume, this.viewState);
  }

  /**
   * A change of the dimension group of a dynamic volume moves a viewport
   * that shows the volume and has no dimension group of its own: the
   * viewport tells it with its own event.
   */
  private readonly onVolumeDimensionGroupChanged = (evt: Event): void => {
    const { volumeId } =
      (evt as CustomEvent<{ volumeId?: string }>).detail ?? {};
    const shown = this.getShownDimensionGroup();

    if (this.viewState.dimensionGroupNumber !== undefined) {
      // A layer can draw the texture of the volume while both show the same
      // group. The render paths hear of the change after this.
      queueMicrotask(this.checkTextureRoom);
    }

    if (
      this.isDestroyed ||
      !shown ||
      shown.volume.volumeId !== volumeId ||
      getOwnDimensionGroupNumber(this.viewState, shown.volume) !== undefined
    ) {
      return;
    }

    this.triggerDimensionGroupChangedEvent();
  };

  setDisplaySetAppearance(props: Partial<PlanarDisplaySetAppearance>): void;
  setDisplaySetAppearance(
    displaySetId: string,
    props: Partial<PlanarDisplaySetAppearance>
  ): void;
  setDisplaySetAppearance(
    displaySetIdOrProps: string | Partial<PlanarDisplaySetAppearance>,
    maybeProps?: Partial<PlanarDisplaySetAppearance>
  ): void {
    resolveSlabThickness(
      (typeof displaySetIdOrProps === 'string'
        ? maybeProps
        : displaySetIdOrProps
      )?.slabThickness
    );
    this.clearResolvedViewCache();

    if (typeof displaySetIdOrProps === 'string') {
      super.setDisplaySetAppearance(displaySetIdOrProps, maybeProps ?? {});
      return;
    }

    super.setDisplaySetAppearance(displaySetIdOrProps);
  }

  /**
   * Stores the appearance of a display set and gives it to the mounted
   * binding. When the new slab needs another render mode than the mounted one
   * (`getRenderModeForAppearance`), the mounted binding keeps the slab
   * thickness and the blend mode that it draws, so it does no work for a slab
   * that is about to move, and gets every other field at once. The stored
   * appearance is the new one, and the remounted binding gets it. When the
   * change starts a remount, the render that it asks for is held with the
   * renders of the remount (`applyRenderingPipelineUpdate`).
   *
   * A slab on a display set that is drawn from its images moves it to the
   * volume of its images in place, by the same remount (`ensureVolume`).
   * When the images form no regular grid the slab is stored and not drawn,
   * with one warning.
   */
  protected override setAppearanceState(
    displaySetId: string,
    props: PlanarDisplaySetAppearance
  ): void {
    const previousProps = this.getAppearanceState(displaySetId);
    const binding = this.bindings.get(displaySetId);

    if (
      previousProps?.slabThickness !== props?.slabThickness ||
      previousProps?.blendMode !== props?.blendMode
    ) {
      this.updateGpuSlabHold(displaySetId, props);
    }

    const decision = this.getRenderModeForAppearance(
      displaySetId,
      previousProps,
      props
    );
    const renderMode = decision?.renderMode;
    const movesAway =
      !!binding &&
      (renderMode === undefined
        ? this.withheldSlabByBinding.has(binding)
        : renderMode !== binding.rendering.renderMode);
    const remounts =
      renderMode !== undefined &&
      (renderMode !== binding?.rendering.renderMode ||
        !!this.pendingRenderPipelineUpdate);

    this.clearResolvedViewCache();

    if (remounts) {
      this.remountRenderHolds += 1;
    }

    if (!movesAway || this.isDestroyed) {
      if (binding) {
        this.withheldSlabByBinding.delete(binding);
      }

      super.setAppearanceState(displaySetId, props);
    } else {
      const mountedSlab =
        this.withheldSlabByBinding.get(binding) ??
        getSlabAppearance(previousProps);

      this.withheldSlabByBinding.set(binding, mountedSlab);
      this.displaySetAppearances.set(displaySetId, props);
      binding.updateAppearance({
        ...this.getAppliedAppearance(displaySetId),
        ...mountedSlab,
      });
      this.render();
    }

    if (remounts) {
      this.volumeMovePassNeeded = false;
      this.startRenderingPipelineUpdate();
      this.releaseRemountRenderHold();
    } else if (binding) {
      this.updateRenderPlan(displaySetId, decision);
    }
  }

  /**
   * The render mode, and its reason, that a mounted display set needs for a
   * new appearance, when it may change: a slab moves a sampled slice to the
   * GPU volume path, and back, and a slab moves a display set that is drawn
   * from its images to the volume path (`requestVolumeMove`). Only a change
   * of the slab thickness or the blend mode runs the decision, so a window
   * level change costs nothing. Returns undefined when the decision does not
   * run, and for images that form no regular grid, which keep the frame
   * path. The caller starts the remount (`applyRenderingPipelineUpdate`) when
   * the mode differs from the mounted one, and also while a pass is pending,
   * because the pending pass may mount the mode that an older appearance
   * chose. Otherwise it stores the reason in the render plan, whose entry
   * reads the new slab.
   */
  private getRenderModeForAppearance(
    displaySetId: string,
    previousProps: PlanarDisplaySetAppearance | undefined,
    props: PlanarDisplaySetAppearance | undefined
  ): PlanarRenderModeDecision | undefined {
    if (
      previousProps?.slabThickness === props?.slabThickness &&
      previousProps?.blendMode === props?.blendMode
    ) {
      return;
    }

    return this.selectRenderModeForAppearance(displaySetId, props);
  }

  /**
   * The render mode, and its reason, that a mounted display set needs for an
   * appearance, by the decision of `getRenderModeForAppearance` without its
   * test of a change.
   */
  private selectRenderModeForAppearance(
    displaySetId: string,
    props: PlanarDisplaySetAppearance | undefined
  ): PlanarRenderModeDecision | undefined {
    const binding = this.bindings.get(displaySetId);
    const mounted = this.mountedDisplaySets.get(displaySetId);

    if (this.isDestroyed || !binding || !mounted) {
      return;
    }

    if (
      !mounted.onVolumePath &&
      (resolveSlabThickness(props?.slabThickness) === 0 ||
        !this.requestVolumeMove(displaySetId))
    ) {
      return;
    }

    const dataSet = mounted.descriptor;
    const options = {
      ...mounted.options,
      volumeId: mounted.options.volumeId ?? mounted.requestedVolumeId,
      role: binding.role,
    };

    try {
      const { renderMode, reason } = selectPlanarRenderPath(dataSet, {
        ...this.getRenderPathDecisionOptions(
          displaySetId,
          options,
          this.viewState.orientation,
          props
        ),
        preferVolumePath: true,
      });

      return { renderMode, reason };
    } catch {
      this.endVolumeMove(displaySetId, false);
      this.volumeMovePassNeeded = false;

      return;
    }
  }

  private readonly onVolumeLoaded = (event: Event): void => {
    const volumeId = (event as CustomEvent<{ volumeId?: string }>).detail
      ?.volumeId;
    if (volumeId && !this.isDestroyed)
      this.refreshVolumeRouting({ completedVolumeId: volumeId });
  };

  /**
   * Moves each layer that the texture budget has no room for off its 3D texture,
   * and back when there is room: after a change of the dimension group, whose
   * texture the pane alone needs, and when the limits change or another pane
   * gives a texture back. The pane draws nothing until the layer has moved, so
   * no frame shows another dimension group.
   */
  private readonly checkTextureRoom = (): void => {
    if (!this.isDestroyed) {
      this.refreshVolumeRouting({ checksTextures: true });
    }
  };

  /** A tilt or resize can change the cost of a slab. A completed CT can
   * also lift the original filtering or texture memory constraint. */
  private refreshVolumeRouting({
    completedVolumeId,
    planeChanged,
    checksTextures,
  }: {
    completedVolumeId?: string;
    planeChanged?: boolean;
    checksTextures?: boolean;
  } = {}): void {
    if (planeChanged) {
      // A cardinal axis briefly costs less than either neighbouring oblique
      // plane. Keep the active GPU path through that crossing. Arm all
      // layers before a remount of the first one can return from this pass.
      for (const id of this.bindings.keys()) {
        const props = this.getAppearanceState(id);
        if (props?.slabThickness) this.updateGpuSlabHold(id, props);
      }
    }
    for (const [id, binding] of this.bindings) {
      if (!this.mountedDisplaySets.get(id)?.onVolumePath) continue;
      const props = this.getAppearanceState(id);
      if (completedVolumeId) {
        const reason = this.renderPlanReasonByDisplaySetId.get(id);
        if (
          (reason !== 'floatFilter' && reason !== 'textureReduced') ||
          this.getAppearanceEventVolumeId(id) !== completedVolumeId
        )
          continue;
      } else if (checksTextures) {
        if (!this.waitsForTexture(id, binding)) continue;
      } else if (!props?.slabThickness) {
        continue;
      }
      // A pass decides each layer just before loading it. A layer not yet
      // reached will read the latest view. For one already loading, restart
      // only if the new view actually changes its destination.
      const pending = this.pendingRenderPipelineUpdate;
      const mode = pending
        ? pending.modes.get(id)
        : binding.rendering.renderMode;
      if (mode === undefined) continue;
      const decision = this.selectRenderModeForAppearance(id, props);
      if (decision && decision.renderMode !== mode) {
        this.startRenderingPipelineUpdate();
        return;
      }
      if (completedVolumeId && !pending && decision)
        this.updateRenderPlan(id, decision);
    }
  }

  /** Whether the texture budget has no room for the 3D texture of a layer. */
  private waitsForTexture(
    displaySetId: string,
    { rendering }: ViewportDataBinding<PlanarDisplaySetAppearance>
  ): boolean {
    return (
      !!rendering.unavailable ||
      this.renderPlanReasonByDisplaySetId.get(displaySetId) === 'textureBudget'
    );
  }

  /**
   * Keeps the 3D texture of a display set while its slab changes: when the
   * plane, slab thickness or blend mode of a display set that draws a slab from
   * the 3D texture (render plan reason `slab` or `slabWork`) changes to
   * another slab, the render path decision holds the 3D texture
   * (`PlanarRenderPathDecisionOptions.holdsGpuSlab`), also for a slab that
   * the CPU would compute, until the slab has not changed for
   * CPU_SLAB_RETURN_DELAY_MS (`releaseGpuSlabHold`). So a slab handle dragged
   * over `rendering.planar.cpuSlab.maxThicknessMm` and back mounts the 3D
   * texture once, and its 3D texture is freed only when the drag rests on a
   * slab that the CPU computes. A change to no slab ends the hold at once.
   */
  private updateGpuSlabHold(
    displaySetId: string,
    props: PlanarDisplaySetAppearance | undefined
  ): void {
    const binding = this.bindings.get(displaySetId);
    const reason = this.renderPlanReasonByDisplaySetId.get(displaySetId);
    const holds =
      !this.isDestroyed &&
      !!binding &&
      resolveSlabThickness(props?.slabThickness) > 0 &&
      getRenderBackendSlotForRenderMode(binding.rendering.renderMode) ===
        'gpuVolume' &&
      (reason === 'slab' || reason === 'slabWork');

    this.endGpuSlabHold(displaySetId);

    if (holds) {
      this.gpuSlabHolds.set(
        displaySetId,
        setTimeout(
          () => this.releaseGpuSlabHold(displaySetId),
          CPU_SLAB_RETURN_DELAY_MS
        )
      );
    }
  }

  /**
   * Ends the hold of the 3D texture of a display set once its slab has
   * rested (`updateGpuSlabHold`): when the decision without the hold gives
   * another render mode, the display set is mounted again
   * (`applyRenderingPipelineUpdate`), and a slab that the CPU computes frees
   * the 3D texture.
   */
  private releaseGpuSlabHold(displaySetId: string): void {
    this.gpuSlabHolds.delete(displaySetId);

    const binding = this.bindings.get(displaySetId);
    const decision = this.selectRenderModeForAppearance(
      displaySetId,
      this.getAppearanceState(displaySetId)
    );

    if (
      binding &&
      decision &&
      decision.renderMode !== binding.rendering.renderMode
    ) {
      this.startRenderingPipelineUpdate();
    }
  }

  /** Stops the hold of the 3D texture of a display set, if any. */
  private endGpuSlabHold(displaySetId: string): void {
    const timer = this.gpuSlabHolds.get(displaySetId);

    if (timer !== undefined) {
      clearTimeout(timer);
      this.gpuSlabHolds.delete(displaySetId);
    }
  }

  /**
   * Returns the current rotation angle in degrees.
   */
  getRotation(): number {
    return (
      this.getResolvedView()?.rotation ??
      normalizePlanarRotation(this.viewState.rotation)
    );
  }

  /**
   * Returns the current world-space anchor point when one is set.
   */
  getAnchorWorld(): Point3 | undefined {
    const anchorWorld = this.viewState.anchorWorld;

    return anchorWorld ? ([...anchorWorld] as Point3) : undefined;
  }

  /**
   * Sets or clears the world-space anchor point.
   */
  setAnchorWorld(point?: Point3): void {
    this.setViewState({
      anchorWorld: point ? ([...point] as Point3) : undefined,
    });
  }

  /**
   * The zoom of the view against the fit, the `zoom` that `getViewFraming()`
   * gives: 1 for the fit, 2 when the picture is twice as large. For a
   * stretched picture `getScale()` gives the scale of each axis.
   */
  getZoom(): number {
    return getPlanarProjectionZoom(this.getProjectionSnapshot());
  }

  /**
   * Returns the current native two-axis Planar scale.
   */
  getScale(): Point2 {
    return getPlanarProjectionScale(this.getProjectionSnapshot());
  }

  /**
   * The stretch of the axes: the scale pair of the view divided by its
   * smaller value, `[2, 1]` for a picture twice as wide as the fit, as the
   * legacy `getAspectRatio()` gave after `setAspectRatio([2, 1])`.
   */
  override getAspectRatio(): Point2 {
    return getNormalizedAspectRatio(this.getScale());
  }

  /**
   * Sets the zoom against the fit, the same for both axes, about a canvas
   * point when one is given: the world point under it stays there. It is
   * `setScale(zoom, canvasPoint)`.
   */
  setZoom(zoom: number, canvasPoint?: Point2): void {
    this.setScale(zoom, canvasPoint);
  }

  /**
   * Sets the native two-axis Planar scale. A scalar keeps legacy uniform zoom
   * behavior; a tuple intentionally changes the displayed aspect ratio.
   */
  setScale(scale: PlanarScaleInput, canvasPoint?: Point2): void {
    const nextScale = normalizePlanarScale(scale);

    if (this.getResolvedView()) {
      this.applyResolvedViewState(
        () =>
          this.getResolvedView().withScale(nextScale, canvasPoint).state
            .viewState
      );
      return;
    }

    if (canvasPoint) {
      this.setScaleAtCanvasPoint(nextScale, canvasPoint);
      return;
    }

    this.setViewState({
      displayArea: undefined,
      scale: nextScale,
      scaleMode: 'fit',
    });
  }

  /**
   * The pan of the view in canvas pixels on the screen: `[0, 0]` for the fit,
   * and the move of the picture on the screen after that, at any zoom.
   */
  getPan(): Point2 {
    return getPlanarProjectionPan(this.getProjectionSnapshot());
  }

  /**
   * Moves the picture so that `getPan` gives this pan. A canvas delta added
   * to `getPan` moves the picture by that delta on the screen.
   */
  setPan(nextPan: Point2): void {
    this.applyResolvedViewState(
      () =>
        this.getResolvedView()?.withPan(nextPan).state.viewState ??
        this.getFallbackViewStateWithPan(this.viewState, nextPan)
    );
  }

  /**
   * Sets the zoom scale anchored to a specific canvas point.
   */
  setScaleAtCanvasPoint(scale: PlanarScaleInput, canvasPoint: Point2): void {
    const nextScale = normalizePlanarScale(scale);

    if (this.getResolvedView()) {
      this.applyResolvedViewState(
        () =>
          this.getResolvedView().withScale(nextScale, canvasPoint).state
            .viewState
      );
      return;
    }

    const worldPoint = this.buildFallbackCanvasToWorld(canvasPoint);
    const { height: canvasHeight, width: canvasWidth } =
      this.getCurrentCanvasDimensions();

    this.setViewState({
      anchorWorld: worldPoint,
      anchorCanvas: [
        canvasPoint[0] / Math.max(canvasWidth, 1),
        canvasPoint[1] / Math.max(canvasHeight, 1),
      ],
      displayArea: undefined,
      scale: nextScale,
      scaleMode: 'fit',
    });
  }

  /**
   * Returns the raw planar view state.
   */
  getViewState(): PlanarViewState {
    return normalizePlanarViewState(this.viewState);
  }

  /**
   * Returns the resolved view snapshot that resolves the raw camera
   * state against the current render context and data geometry.
   */
  getResolvedView(
    args: {
      frameOfReferenceUID?: string;
      sliceIndex?: number;
    } = {}
  ) {
    return this.resolveCachedViewState(this.viewState, args);
  }

  // ====================================================================
  // Public API -- view reference & synchronization
  // ====================================================================

  /**
   * Builds a spatial reference object for cross-viewport synchronization.
   *
   * @param viewRefSpecifier - Optional fields that refine the produced
   * reference object.
   * @returns A spatial view reference for the current planar state.
   */
  getViewReference(
    viewRefSpecifier: ViewReferenceSpecifier = {}
  ): ViewReference {
    return this.viewReferences.getViewReference(viewRefSpecifier);
  }

  /**
   * Builds a stable id for the current view reference.
   *
   * @param viewRefSpecifier - Optional fields that refine the produced
   * reference id.
   * @returns A stable identifier for the current planar reference state.
   */
  getViewReferenceId(viewRefSpecifier: ViewReferenceSpecifier = {}): string {
    return this.viewReferences.getViewReferenceId(viewRefSpecifier);
  }

  /**
   * Moves the view to the slice, the plane and the dimension group of a view
   * reference. The source stays the source: a reference of an overlay moves
   * the source to the plane and the point of the reference, and no reference
   * makes another display set the source.
   */
  setViewReference(viewRef: ViewReference): void {
    this.viewReferences.setViewReference(viewRef);
  }

  /**
   * Returns the active image-data object when the current render path exposes
   * one.
   *
   * @param volumeId - Optional: when the viewport displays several volumes
   * (eg a fusion viewport), return the image data of the binding showing
   * this volume rather than of the active/default binding.  Mirrors the
   * `getImageData(volumeId?)` signature of the 5.x volume viewport, which
   * per-target consumers (eg annotation statistics) call.
   * @returns The image-data object, if exposed by the render path.
   */
  getImageData(volumeId?: string): IImageData | CPUIImageData | undefined {
    if (volumeId) {
      const displaySetId = this.getDisplaySetIdForVolumeId(volumeId);
      const binding = displaySetId ? this.getBinding(displaySetId) : undefined;
      return binding?.getImageData?.();
    }
    return this.getCurrentBinding()?.getImageData?.();
  }

  // ====================================================================
  // Public API -- coordinate transforms
  // ====================================================================

  /**
   * Converts canvas-space to world-space through the resolved semantic view.
   */
  canvasToWorld(canvasPos: Point2): Point3 {
    const resolvedView = this.getResolvedView();

    if (!resolvedView) {
      return this.buildFallbackCanvasToWorld(canvasPos);
    }

    return resolvedView.canvasToWorld(canvasPos);
  }

  /**
   * Converts world-space to canvas-space through the resolved semantic view.
   */
  worldToCanvas(worldPos: Point3): Point2 {
    const resolvedView = this.getResolvedView();

    if (!resolvedView) {
      return this.buildFallbackWorldToCanvas(worldPos);
    }

    return resolvedView.worldToCanvas(worldPos);
  }

  /**
   * Returns the frame of reference UID from the resolved view,
   * resolving against the active binding's spatial metadata. Images without
   * one get one made from the set of the images, the same on every viewport
   * of those images; a viewport without data gets
   * `planarNext-viewport-<id>`.
   */
  override getFrameOfReferenceUID(): string {
    return this.viewReferences.getFrameOfReferenceUID();
  }

  /**
   * Returns whether the active dataset contains the given image id.
   *
   * @param imageId - Image id to look up in the active dataset.
   * @returns `true` when the image id is present in the active dataset.
   */
  hasImageId(imageId: string): boolean {
    return this.getImageIds().includes(imageId);
  }

  /**
   * Returns whether the active dataset contains an image with the given URI.
   *
   * @param imageURI - URI form of the image id to look up.
   * @returns `true` when a matching image URI exists in the active dataset.
   */
  hasImageURI(imageURI: string): boolean {
    return this.getImageIds().some(
      (imageId) => imageIdToURI(imageId) === imageURI
    );
  }

  /**
   * Returns whether a mounted display set, the source or an overlay, is the
   * volume of this id (`getMountedVolumeId`), whether the viewport draws its
   * images as they are or cuts its slices from the volume. A volume that the
   * cache does not hold, which the images would only get, does not count,
   * and neither does a volume of the same images under another id or of the
   * same frame of reference.
   *
   * @param volumeId - Volume id to compare against the mounted display sets.
   * @returns `true` when a mounted display set is that volume.
   */
  hasVolumeId(volumeId: string): boolean {
    for (const displaySetId of this.bindings.keys()) {
      if (this.getMountedVolumeId(displaySetId) === volumeId) {
        return true;
      }
    }

    return false;
  }

  /**
   * Returns whether the volume of a mounted display set
   * (`getMountedVolumeId`) has an id that contains the given URI fragment:
   * the volume of the source or of any overlay, as the legacy volume viewport
   * looked through all its volumes, however the viewport draws it. A viewport
   * with no data has none.
   *
   * @param volumeURI - Volume URI substring to compare against the volume ids.
   * @returns `true` when the volume of a mounted display set has the URI.
   */
  hasVolumeURI(volumeURI: string): boolean {
    for (const displaySetId of this.bindings.keys()) {
      if (this.getMountedVolumeId(displaySetId)?.includes(volumeURI)) {
        return true;
      }
    }

    return false;
  }

  /**
   * The volume of a mounted display set, however the viewport draws it: the
   * volume that its slices are cut from, or, while its images are drawn as
   * they are, the volume of those images that the cache holds under the id
   * that the display set has as a volume (the `volumeId` of its mount, else
   * of its registration, else the id of its images). A volume that the cache
   * does not hold is one that the images would only get, and does not
   * count: nothing is made or loaded to answer. Undefined for a display set
   * that is not mounted.
   */
  private getMountedVolumeId(displaySetId: string): string | undefined {
    const binding = this.getBinding(displaySetId);

    if (!binding) {
      return;
    }

    const { volumeId } = binding.data as LoadedData<PlanarPayload>;

    if (isVolumeRenderMode(binding.rendering.renderMode)) {
      return volumeId;
    }

    const requestedVolumeId =
      this.mountedDisplaySets.get(displaySetId)?.requestedVolumeId;
    const ownVolumeId = requestedVolumeId
      ? toCacheVolumeId(requestedVolumeId)
      : volumeId;

    return ownVolumeId && cache.getVolume(ownVolumeId)
      ? ownVolumeId
      : undefined;
  }

  /**
   * Returns whether a spatial plane is viewable in the current planar state.
   *
   * @param planeRestriction - Plane description to test against the current
   * viewport state.
   * @param options - Optional compatibility flags for the spatial check.
   * @returns `true` when the plane can be viewed in this viewport state.
   */
  isPlaneViewable(
    planeRestriction: PlaneRestriction,
    options?: ReferenceCompatibleOptions
  ): boolean {
    return this.viewReferences.isPlaneViewable(planeRestriction, options);
  }

  /**
   * A check that answers `isReferenceViewable` for many references against
   * the view as it is now, as on every viewport. It reads the reference
   * contexts of the view and the image on display once, so that a filter of
   * the annotations of a draw does not resolve the view and read the
   * metadata of the image on display for each annotation. Make a new one
   * after the view changes.
   *
   * One rule answers, whether the viewport draws the images of a display set
   * as they are or cuts its slices from their volume, and after a change of
   * render backend or texture: the same content on the same slice gives the
   * same answer. A reference is viewable when it names what the viewport
   * has mounted, and lies in the plane, on the slice and in the dimension
   * group on display. `withNavigation` also takes another slice or
   * dimension group of that plane. `withOrientation` takes another plane,
   * through the focal point of the view, as a turn about it shows it; with
   * both, any slice of another plane.
   *
   * - What the reference names: its frame of reference, display set and
   *   volume must be those of a mounted display set; the volume of a display
   *   set counts however it is drawn (`hasVolumeId`). A reference of other
   *   data is taken by the image that it names, which a mounted display set
   *   must have, or else by its plane and point. An image needs no frame of
   *   reference: it names its data itself.
   * - The image on display, named by its image id, is viewable with any
   *   options and whatever plane the reference names, unless the reference
   *   names a dimension group, which must hold. `asOverlay` also takes
   *   an image that lies on it. Another image of a mounted display set is
   *   viewable with navigation in the plane of the images, where each image
   *   shows in its own plane, as in a series of several orientations, and
   *   with orientation and navigation in another plane.
   * - A reference that places itself by its focal point alone
   *   (`locatesOnlyByPoint`: no image, slice index, range or plane
   *   restriction) is viewable when the point lies within the slice on
   *   display (`SliceBand`), with or without `asNearbyProjection`: from half
   *   the distance to the slice before it to half the distance to the slice
   *   after it, half open, so a point halfway between two slices is on one.
   *   In the plane of the images that is half the distance to the
   *   neighbouring image on each side (`getStackImageHalfSlices`), else half
   *   the scroll step of the volume along the view. With navigation it is
   *   viewable on every slice of its plane. One with no focal point is
   *   placed by the points of its annotation (`points`), each of which must
   *   lie there; one with neither, as `{ displaySetId }`, is viewable on
   *   every slice.
   * - A plane restriction holds its point as a focal point does. A reference
   *   over a range of slices (`multiSliceReference`) is viewable on every
   *   slice of the range; its plane restriction, which pins its first slice,
   *   is not asked then.
   * - A slice index counts in the slices of the view, as `getSliceIndex`
   *   gives them, when the reference counts the same way: one with a volume
   *   id along the view of a volume, one without in the order of the image
   *   ids. Across the two, the image and the plane restriction of the
   *   reference decide.
   * - `withOrientation` turns only what can show another plane: a volume, or
   *   images that form a regular grid, as `setViewReference` turns them. A
   *   slice index of another plane is no slice of the view: only a point
   *   places such a reference, with orientation and navigation.
   *   `asVolume` asks whether the data would show the reference as a volume
   *   of any plane, regular or not: it turns and moves, and a reference that
   *   names no image is viewable when it names a volume or a frame of
   *   reference of the viewport.
   * - A reference with a point, a direction or a slice index that is not a
   *   finite number is not viewable with any option, and `setViewReference`
   *   moves nothing for it.
   *
   * @returns The check: for a view reference and options, `true` when the
   * reference can be viewed in the view of the moment the check was made.
   */
  getReferenceViewableCheck(): ReferenceViewableCheck {
    const currentImageId = this.getCurrentImageId();
    let sourceCanTurn: boolean | undefined;
    const canTurn = (): boolean =>
      (sourceCanTurn ??= this.canSourceMoveToVolume());
    let band: SliceBand | null | undefined;
    const isNearSliceOnDisplay = (point: Point3): boolean => {
      band ??= this.createSliceBand(currentImageId) ?? null;

      return Boolean(band) && isPointInSliceBand(band, point);
    };
    let camera: Pick<ICamera, 'focalPoint' | 'viewPlaneNormal'> | null;
    const getCamera = () =>
      (camera ??= this.getResolvedView()?.toICamera() ?? null);
    const contexts = this.getReferenceViewContexts().map((reference) => ({
      ...reference,
      isPointOnSlice: isNearSliceOnDisplay,
    }));

    return (viewRef, options = {}) => {
      if (!viewRef || hasNonFiniteViewReferenceGeometry(viewRef)) {
        return false;
      }

      // The phase of a reference that names one still counts.
      if (
        currentImageId &&
        viewRef.referencedImageId === currentImageId &&
        viewRef.dimensionGroupNumber === undefined
      ) {
        return true;
      }

      const checkOptions = {
        ...options,
        withOrientation: Boolean(
          options.asVolume || (options.withOrientation && canTurn())
        ),
      };
      const reference = currentImageId
        ? getPlanarReferenceForViewableCheck(viewRef)
        : withPlaneOfImage(
            getPlanarReferenceForViewableCheck(viewRef),
            contexts
          );

      if (locatesOnlyByPoint(viewRef)) {
        if (!isViewReferenceViewable(reference, contexts, checkOptions)) {
          return (
            Boolean(options.asVolume) &&
            isViewReferenceViewableAsVolume(reference, contexts)
          );
        }

        const points = viewRef.cameraFocalPoint
          ? [viewRef.cameraFocalPoint]
          : (options.points ?? []);

        if (!points.length || options.withNavigation || options.asVolume) {
          return true;
        }

        if (checkOptions.withOrientation) {
          return points.every((point) =>
            isOnTurnedSlice(point, viewRef.viewPlaneNormal, {
              cameraFocalPoint: getCamera()?.focalPoint as Point3,
            })
          );
        }

        return points.every(isNearSliceOnDisplay);
      }

      const imageReference =
        currentImageId && options.withNavigation
          ? getPlanarImageReferenceForStack(reference)
          : undefined;

      return (
        isViewReferenceViewable(reference, contexts, checkOptions) ||
        Boolean(
          imageReference &&
            isViewReferenceViewable(imageReference, contexts, checkOptions)
        ) ||
        (Boolean(options.asVolume) &&
          isViewReferenceViewableAsVolume(reference, contexts))
      );
    };
  }

  /**
   * The slice on display as a part of the world (`SliceBand`), for the
   * library itself (`getSliceBand` at run time, in no declaration): the
   * tools decide by it whether an annotation is on the slice, the same way
   * whether the viewport draws the images or cuts the slice from their
   * volume. Undefined while the viewport shows nothing.
   */
  [SLICE_BAND_MEMBER](): SliceBand | undefined {
    return this.createSliceBand(this.getCurrentImageId());
  }

  /**
   * The slice band of the slice on display. In the plane of the images it
   * lies on the image on display and reaches half the distance to the
   * neighbouring image on each side (`getStackImageHalfSlices`), by the
   * image planes of the images, so the images drawn as they are and their
   * volume give the same band. In a plane across the images it lies on the
   * slice of the volume that the view is on (`getSliceIndex`), which the
   * contour cuts of a segmentation are drawn for, and reaches half the scroll
   * step each way. The focal point can lie anywhere in it, as after a jump to
   * a point.
   */
  private createSliceBand(
    currentImageId: string | undefined
  ): SliceBand | undefined {
    const view = this.getResolvedView()?.toICamera();
    const viewNormal = view?.viewPlaneNormal;
    const length = viewNormal
      ? Math.hypot(viewNormal[0], viewNormal[1], viewNormal[2])
      : 0;

    if (!view?.focalPoint || !(length > 0)) {
      return;
    }

    const normal: Point3 = [
      viewNormal[0] / length,
      viewNormal[1] / length,
      viewNormal[2] / length,
    ];
    const FrameOfReferenceUID = this.getFrameOfReferenceUID();

    if (currentImageId) {
      const imageIds = this.getSliceImageIds();
      const imageIdIndex = Math.max(0, imageIds.indexOf(currentImageId));
      // The image data of images drawn as they are is that of the image on
      // display; that of a volume starts at its first slice.
      const imagePlane = isImageRenderMode(
        this.getCurrentBinding()?.rendering.renderMode
      )
        ? (this.getImageData() as CPUIImageData | undefined)
        : getImagePlaneData(currentImageId);

      if (!imagePlane) {
        return;
      }

      const halfSlices = getStackImageHalfSlices(
        imageIds,
        imageIdIndex,
        imagePlane
      );
      const imageNormal = imagePlane.direction.slice(6, 9) as Point3;
      // The half slices count along the normal of the image, which the view
      // can look along either way.
      const reversed =
        vec3.dot(imageNormal as unknown as vec3, normal as unknown as vec3) < 0;

      return {
        FrameOfReferenceUID,
        point: [...imagePlane.origin] as Point3,
        normal,
        below: reversed ? halfSlices.above : halfSlices.below,
        above: reversed ? halfSlices.below : halfSlices.above,
        byImage:
          !hasImagePosition(currentImageId) ||
          hasNeighbourImageAtSamePosition(imageIds, imageIdIndex, imageNormal),
      };
    }

    const volume = this.mountedData.getImageVolume();

    if (!volume) {
      return;
    }

    const grid = getPlanarVolumeSliceGrid(volume, normal);
    const { step } = grid;

    return {
      FrameOfReferenceUID,
      point: placePointOnGridSlice(grid, normal, view.focalPoint as Point3),
      normal,
      below: step / 2,
      above: step / 2,
    };
  }

  /**
   * Goes to a slice by its index, and resolves the id of its image.
   *
   * On a stack `getCurrentImageIdIndex` gives the new index at once, and the
   * promise resolves once the image is shown or its load failed. Asking for
   * the index that is shown resolves at once. Asking again for an index whose
   * image failed to load loads it again.
   *
   * In a volume the index counts the slices along the view, which can run
   * against the order of `getImageIds`. To go to an image by its id use
   * `setViewReference({ referencedImageId })`.
   *
   * @param imageIdIndex - Requested zero-based index, kept between the first
   * and the last slice of the view.
   * @returns The id of the image of that slice. It is undefined, as
   * `getCurrentImageId`, for a slice of a volume that shows no single image.
   */
  setImageIdIndex(imageIdIndex: number): Promise<string | undefined> {
    const imageIds = this.getImageIds();

    if (!imageIds.length) {
      return Promise.reject(
        new Error('[PlanarViewport] Cannot set image index on empty stack')
      );
    }

    const clampedImageIdIndex = Math.min(
      Math.max(0, imageIdIndex),
      this.getMaxImageIdIndex()
    );
    const rendering = this.getCurrentPlanarRendering();

    if (isVolumeRenderMode(rendering?.renderMode)) {
      const sliceWorldPoint =
        this.getVolumeSliceWorldPointForImageIdIndex(clampedImageIdIndex);

      if (sliceWorldPoint) {
        this.setViewState({
          slice: {
            kind: 'volumePoint',
            sliceWorldPoint,
          },
        });
      }

      return Promise.resolve(this.getCurrentImageId());
    }

    const resolvedImageId =
      imageIds[clampedImageIdIndex] || imageIds[imageIds.length - 1];
    const imageLoads =
      rendering?.renderMode === PlanarRenderModeId.VTK_FRAME ||
      rendering?.renderMode === PlanarRenderModeId.CANVAS_FRAME
        ? rendering
        : undefined;

    if (
      readContentMode(this) === 'stack' &&
      imageLoads?.failedImageIdIndex === clampedImageIdIndex
    ) {
      imageLoads.lastRequestedImageIdIndex = undefined;
      imageLoads.failedImageIdIndex = undefined;
    }

    this.setViewState({
      slice: {
        kind: 'stackIndex',
        imageIdIndex: clampedImageIdIndex,
      },
    });

    // A second request for the same frame shares its pending load.
    if (
      imageLoads?.imageLoad &&
      imageLoads.lastRequestedImageIdIndex === clampedImageIdIndex
    ) {
      return imageLoads.imageLoad.then(() => resolvedImageId);
    }

    return Promise.resolve(resolvedImageId);
  }

  /**
   * Scrolls by a signed number of steps, with the scroll of
   * `utilities.scroll`: the same request gives the same position and the
   * same event by either. A step is one image of a stack or one slice of the
   * source volume along the view, in any orientation. Without `loop` the
   * scroll stops at the first and at the last one, and when it stops there
   * short of the step it asked for it fires SCROLL_OUT_OF_BOUNDS on the
   * element and on the eventTarget.
   *
   * @param delta - Signed number of steps to move by.
   * @param options - `loop` wraps at both ends; `scrollSlabs` makes a step
   * the slab thickness of the source in volume mode; `volumeId` names
   * another volume of the viewport whose spacing along the view gives the
   * step in volume mode.
   * @returns The id of the image that it goes to, undefined for a slice of a
   * volume that shows no single image, out of the acquisition plane.
   */
  scroll(
    delta: number,
    options: Omit<ScrollOptions, 'delta'> = {}
  ): Promise<string | undefined> {
    return scrollViewport(this, { ...options, delta });
  }

  /**
   * Sets the orientation of the view. It is `setViewState({ orientation })`:
   * the same input gives the same view by either call.
   *
   * A source that is drawn from its images moves to the volume of its
   * images in place for an orientation that is not their plane (see
   * `setViewState` for how the call and the volume meet). When the images
   * form no regular grid the call changes nothing,
   * with one warning, and does not throw. `canRenderOrientation` says
   * beforehand whether the view can take an orientation.
   *
   * @param orientation - The orientation of the view (see `PlanarOrientation`).
   */
  setOrientation(orientation: PlanarOrientation): void {
    this.setViewState({ orientation });
  }

  /**
   * Makes sure that a display set is drawn from the volume of its images
   * (the volume path), and moves it there in place when it is drawn from its
   * images (the frame path).
   *
   * Internal: an application has nothing to call. The library moves a
   * display set by itself where only a volume draws what is asked: a turn to
   * another plane (`setOrientation`, `setViewState({ orientation })`,
   * `setViewReference` of another plane), a slab (`setDisplaySetAppearance`
   * with a `slabThickness` above 0), and the tools that need the volume
   * (Crosshairs, the magnify loupe). A layer and a segmentation of another
   * series are cut out of their own volume at the plane of the source
   * without a move. The tools of this repository call it across packages,
   * so it is not private.
   *
   * The move is one pass of the in-place remount: the volume is created (the
   * load of every image of the series starts; the volume reads the images of
   * the cache, so there is no second copy) and the display set is mounted on
   * it while the renders are held, so no empty pane is drawn. The view keeps
   * the image on display by its position (the volume sorts its slices by
   * position, so the index can change), the zoom, the pan, the rotation and
   * the flips, the window, the invert and the VOI LUT function that the
   * image on display was drawn with, and the overlays, the annotations and
   * the tool group of the pane. An overlay that can takes the volume path
   * with its source. `RENDER_PLAN_CHANGED` fires once for each display set
   * that moves and `RENDERING_PIPELINE_CHANGED` once for the pass. The move
   * goes one way: the display set stays on the volume until the next
   * `setDisplaySets`.
   *
   * It does not move images that form no regular grid: a series that is no
   * valid volume, that has uneven slice spacing or a missing slice, or two
   * images at one position (`isRegularVolumeGrid`), unless the display set
   * names a volume of the cache. It then resolves false and warns once.
   *
   * @internal
   * @param displaySetId - The display set; the source when not given.
   * @returns Whether the display set is on the volume path after the call.
   */
  async ensureVolume(displaySetId?: string): Promise<boolean> {
    const targetDisplaySetId = displaySetId ?? this.getSourceDisplaySetId();

    if (!targetDisplaySetId || !this.requestVolumeMove(targetDisplaySetId)) {
      return false;
    }

    this.startRequestedVolumeMoves();

    while (this.pendingRenderPipelineUpdate) {
      await this.pendingRenderPipelineUpdate.update.catch(() => undefined);
    }

    return (
      this.mountedDisplaySets.get(targetDisplaySetId)?.onVolumePath === true
    );
  }

  /**
   * Asks for the move of a mounted display set from the frame path to the
   * volume path, which the next pass of `applyRenderingPipelineUpdate` makes
   * (`startRequestedVolumeMoves`). Gives true for a display set that is on
   * the volume path already. Gives false, with one warning for each mount,
   * for a display set that is not mounted or whose images cannot move
   * (`PlanarRenderPathDecisionService.canMoveToVolumePath`).
   */
  private requestVolumeMove(
    displaySetId: string,
    move: PlanarVolumeMove = {}
  ): boolean {
    const mounted = this.mountedDisplaySets.get(displaySetId);

    if (this.isDestroyed || !mounted || !this.bindings.has(displaySetId)) {
      return false;
    }

    if (mounted.onVolumePath) {
      return true;
    }

    if (
      !defaultPlanarRenderPathDecisionService.canMoveToVolumePath(
        mounted.descriptor,
        { volumeId: mounted.requestedVolumeId }
      )
    ) {
      if (!this.warnedOfNoVolume.has(displaySetId)) {
        this.warnedOfNoVolume.add(displaySetId);
        log.warn(
          `[PlanarViewport] The images of the display set "${displaySetId}" form no regular grid (one series of one size and orientation, with even spacing and a consistent step between slice origins). Viewport ${this.id} keeps the acquired images without reconstruction or slabs.`
        );
      }

      return false;
    }

    const pending = this.volumeMoves.get(displaySetId);

    this.volumeMoves.set(displaySetId, {
      ...move,
      ...pending,
      viewReference: move.viewReference ?? pending?.viewReference,
    });
    this.volumeMovePassNeeded = this.volumeMovePassNeeded || !pending;

    return true;
  }

  /**
   * Whether the source can be drawn from the volume of its images: it is on
   * the volume path, or its images can move there
   * (`PlanarRenderPathDecisionService.canMoveToVolumePath`), as a turn to
   * another plane moves them. Asks nothing and warns of nothing.
   */
  private canSourceMoveToVolume(): boolean {
    const displaySetId = this.getSourceDisplaySetId();
    const mounted = displaySetId
      ? this.mountedDisplaySets.get(displaySetId)
      : undefined;

    if (!mounted || !this.bindings.has(displaySetId)) {
      return false;
    }

    return (
      mounted.onVolumePath ||
      defaultPlanarRenderPathDecisionService.canMoveToVolumePath(
        mounted.descriptor,
        { volumeId: mounted.requestedVolumeId }
      )
    );
  }

  /** Starts the pass that makes the moves that `requestVolumeMove` took. */
  private startRequestedVolumeMoves(): void {
    if (!this.volumeMovePassNeeded) {
      return;
    }

    this.volumeMovePassNeeded = false;
    this.startRenderingPipelineUpdate();
  }

  /**
   * Turns a source that is drawn from its images to the plane of a view
   * reference, for `setViewReference`: asks for its move to the volume, gives
   * the view state the plane of the reference at once, and keeps the
   * reference, which the view goes to once the volume is mounted. Gives
   * false when the images cannot move.
   */
  private turnToViewReference(viewRef: ViewReference): boolean {
    const sourceDisplaySetId = this.getSourceDisplaySetId();

    if (
      !sourceDisplaySetId ||
      !viewRef.viewPlaneNormal ||
      !this.requestVolumeMove(sourceDisplaySetId, {
        orientationBefore: this.viewState.orientation,
        viewReference: viewRef,
      })
    ) {
      return false;
    }

    this.setViewState({ orientation: getOrientationOfReference(viewRef) });

    return true;
  }

  /**
   * Reports whether the viewport could render the given orientation for the
   * current (or a specified) source data, without throwing.
   *
   * Acquisition-aligned orientations are always renderable; reformatted
   * orientations (AXIAL/SAGITTAL/CORONAL) require volume-backed data. Use this
   * to pre-check before `setOrientation()` / `setViewState({ orientation })`
   * (for example to enable/disable an MPR control) instead of relying on the
   * render-path decision service throwing on an unsupported request.
   *
   * For a display set that is drawn from its images the answer is true for
   * the plane of its images, and for any other orientation when its images
   * can move to the volume: they form a regular grid. For a
   * display set that is not mounted it says whether a mount with that
   * orientation would render.
   *
   * @param orientation - The orientation to test.
   * @param displaySetId - Optional display set id; defaults to the active source.
   * @returns `true` when the orientation can be rendered for the data.
   */
  canRenderOrientation(
    orientation: PlanarOrientation,
    displaySetId?: string
  ): boolean {
    const targetDisplaySetId = displaySetId ?? this.getSourceDisplaySetId();

    if (!targetDisplaySetId) {
      return false;
    }

    const dataSet = this.getDescriptor(targetDisplaySetId);

    if (!dataSet) {
      return false;
    }

    try {
      return this.canShowOrientation(
        targetDisplaySetId,
        this.resolveOrientation(
          orientation,
          dataSet.imageIds,
          this.getResolvedCameraForEvent()?.viewPlaneNormal
        )
      );
    } catch {
      return false;
    }
  }

  /**
   * Resets the view state back to the viewport defaults.
   *
   * Navigation state such as the current slice remains unchanged. A reset of
   * the pan and the zoom shows the display area that was last given with
   * `storeAsInitialCamera: true` (in `defaultOptions.displayArea` or in a
   * view state patch), and clears any other display area, as the legacy
   * `resetCamera` applied the display area of the options.
   *
   * A reset of the orientation goes back to the orientation of the viewport
   * options. It never moves a source that draws its images to the volume:
   * such a source goes back to the plane of its images
   * (`getResetOrientation`).
   *
   * With `resetRotation: false` the rotation stays. A reset of the pan and the
   * zoom then shows the display area `{ imageArea: [1, 1] }` when none was
   * stored: it fits the slice as it is turned, also after a resize, where the
   * plain fit is always that of the slice at rotation 0.
   *
   * @param options - Flags controlling which view-state fields are reset.
   * @returns Always `true` for compatibility with legacy viewport contracts.
   */
  resetViewState(options?: PlanarResetViewStateOptions): boolean {
    const {
      resetPan = true,
      resetZoom = true,
      resetOrientation = true,
      resetFlip = true,
      resetRotation = true,
      resetDimensionGroup = true,
    } = options || {};
    const nextCamera: Partial<PlanarViewState> = {
      rotation: resetRotation ? 0 : (this.viewState.rotation ?? 0),
    };

    if (resetPan) {
      nextCamera.anchorWorld = undefined;
      nextCamera.anchorCanvas = [0.5, 0.5];
    }

    if (resetZoom) {
      nextCamera.scale = [1, 1];
      nextCamera.scaleMode = 'fit';
    }

    if (resetOrientation) {
      nextCamera.orientation = this.getResetOrientation();
    }

    if (resetFlip) {
      nextCamera.flipHorizontal = false;
      nextCamera.flipVertical = false;
    }

    if (resetPan && resetZoom) {
      nextCamera.displayArea =
        cloneDisplayArea(this.initialDisplayArea) ??
        (nextCamera.rotation ? { imageArea: [1, 1] } : undefined);
    }

    if (resetDimensionGroup) {
      nextCamera.dimensionGroupNumber = undefined;
    }

    this.setViewState(nextCamera);
    this.triggerCameraResetEvent();

    return true;
  }

  /**
   * The orientation that `resetViewState` goes back to: the orientation of
   * the viewport options, by the rule of `resolveRequestedOrientation`. For a
   * source that draws its images and whose viewport options name another
   * plane than that of the images, it is ACQUISITION: a reset shows the
   * images as their mount showed them and asks for no volume.
   */
  private getResetOrientation(): PlanarViewState['orientation'] {
    const orientation = this.resolveRequestedOrientation(
      undefined,
      this.getImageIds()
    );
    const sourceDisplaySetId = this.getSourceDisplaySetId();
    const mounted = sourceDisplaySetId
      ? this.mountedDisplaySets.get(sourceDisplaySetId)
      : undefined;

    return mounted &&
      !mounted.onVolumePath &&
      !defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        mounted.descriptor,
        orientation
      )
      ? OrientationAxis.ACQUISITION
      : orientation;
  }

  /**
   * Resets view state after a resize using the same behavior as
   * `resetViewState`.
   *
   * @returns Always `true` for compatibility with legacy viewport contracts.
   */
  resetViewStateForResize(): boolean {
    return this.resetViewState({ resetDimensionGroup: false });
  }

  // ====================================================================
  // Public API -- lifecycle
  // ====================================================================

  /**
   * Returns whether this viewport bypasses the shared rendering pipeline:
   * only on a device without WebGL, where it draws itself on the CPU.
   */
  getUseCustomRenderingPipeline(): boolean {
    return isWebGLUnavailable();
  }

  /**
   * @internal Whether the display sets are drawn on the CPU canvas, so that
   * `render` draws them at once. The rendering engine then calls `render` in its
   * frame: the vtk.js canvas is hidden and has nothing to show.
   */
  drawsOnOwnCanvas(): boolean {
    return (
      getRenderSurfaceForRenderMode(
        this.renderContext.renderPath.renderMode
      ) === 'cpu'
    );
  }

  /**
   * Marks the viewport as waiting for a draw. While the source loads the
   * image of a scroll the status is LOADING, and LOAD_FAILED after that load
   * failed: every draw then shows the image before, and the status tells the
   * tools that no drawing can start on it. Without a display set the status
   * stays NO_DATA, also when the rendering engine draws the empty pane.
   */
  override setNeedsRender(): void {
    if (!this.bindings.size) {
      this.viewportStatus = ViewportStatus.NO_DATA;
      return;
    }

    const rendering = this.getSourceBehindItsRequest();

    if (!rendering) {
      this.heldImageLoad = undefined;
      super.setNeedsRender();
      return;
    }

    const { imageLoad, lastRequestedImageIdIndex } = rendering;
    if (lastRequestedImageIdIndex === rendering.failedImageIdIndex) {
      this.viewportStatus = ViewportStatus.LOAD_FAILED;
      return;
    }

    this.viewportStatus = ViewportStatus.LOADING;
    if (this.heldImageLoad !== imageLoad) {
      this.heldImageLoad = imageLoad;
      void imageLoad.then(() => {
        // Placing the new image releases the hold. If the current load
        // ended without placing it, redraw once with the previous image.
        if (
          this.heldImageLoad === imageLoad &&
          rendering.imageLoad === imageLoad
        ) {
          this.heldImageLoad = undefined;
          rendering.failedImageIdIndex = lastRequestedImageIdIndex;
          this.render();
        }
      });
    }
  }

  /** Remembers what the drawn frame shows, see `awaitsFirstImage`. */
  override setRendered(): void {
    const rendering = this.getCurrentPlanarRendering();

    if (rendering) {
      this.drawnRenderings.add(rendering);
    }

    this.showsPicture = this.bindings.size > 0;
    super.setRendered();
  }

  /**
   * The source while it is drawn from its images and does not show the image
   * that was asked for last: its load is running, or it failed.
   */
  private getSourceBehindItsRequest():
    | PlanarVtkFrameRendering
    | PlanarCanvasFrameRendering
    | undefined {
    const rendering = this.getCurrentPlanarRendering();

    return (rendering?.renderMode === PlanarRenderModeId.CANVAS_FRAME ||
      rendering?.renderMode === PlanarRenderModeId.VTK_FRAME) &&
      rendering.imageLoad &&
      rendering.lastRequestedImageIdIndex !== undefined &&
      rendering.lastRequestedImageIdIndex !== rendering.currentImageIdIndex
      ? rendering
      : undefined;
  }

  /**
   * For the image of a layer that is drawn from its images over the source:
   * resolves once the source shows the image that was asked for last (true)
   * or its load ended without it (false). A pan draws the pane while the
   * source still loads, and must not show the layer of the next slice over
   * the picture of this one.
   */
  private whenSourceImageShown(
    displaySetId: string
  ): Promise<boolean> | undefined {
    const source = this.getSourceBehindItsRequest();

    if (!source || this.getCurrentBinding()?.data.id === displaySetId) {
      return;
    }

    const { lastRequestedImageIdIndex } = source;

    return source.imageLoad.then(
      () => source.currentImageIdIndex === lastRequestedImageIdIndex
    );
  }

  /**
   * Whether the source loads an image and has drawn nothing since its mount,
   * as a stack that opens on an `initialViewReference`: there is no picture
   * to keep on display, and the image that the mount started with is not the
   * one of the view.
   */
  private awaitsFirstImage(): boolean {
    return (
      this.viewportStatus === ViewportStatus.LOADING &&
      !this.drawnRenderings.has(this.getCurrentPlanarRendering())
    );
  }

  /**
   * Resizes the internal CPU canvas and notifies active render bindings.
   * The CPU canvas takes the size that the rendering engine gives the canvas
   * of the pane (`getDevicePixelSize` of the box that holds that canvas), so
   * a pane has one canvas size on the CPU and on the GPU.
   * The display sets drawn on the CPU are drawn again at once on the
   * resized canvas (`drawClearedCpuCanvas`). The view keeps its camera
   * through the new size, as the legacy viewports did
   * (`keepCameraThroughResize`). A resize while the element has no size
   * keeps the size that the view is framed at, so the view stays. A framing
   * written while the element had no size is set again at the new size, see
   * `setViewFraming`.
   */
  resize(): void {
    if (this.isDestroyed) {
      return;
    }

    const pending = this.takePendingViewFraming();
    const previousView = this.getResolvedView();

    this.clearResolvedViewCache();
    // The canvas CSS size may have changed; drop the cached dimensions so the
    // next resolve/transform re-reads clientWidth/clientHeight exactly once.
    this.cachedCanvasDimensions = undefined;
    const { canvas } = this.renderContext.cpu;
    const { width: targetWidth, height: targetHeight } = getDevicePixelSize(
      this.renderContext.vtk.canvas?.parentElement ?? this.element
    );

    const cpuCanvasCleared =
      canvas.width !== targetWidth || canvas.height !== targetHeight;
    const { composition } = this.renderContext.cpu;
    const renderPassOfClear = composition.renderPassId;

    if (cpuCanvasCleared) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }

    const previousCamera = this.keepCameraThroughResize(previousView);

    this.resizeBindingsWithActiveFirst();

    if (cpuCanvasCleared && targetWidth > 0 && targetHeight > 0) {
      this.refreshVolumeRouting();
    }

    if (previousCamera) {
      this.triggerCameraModifiedEvent(previousCamera, 'resize');
    }

    this.applyPendingViewFraming(pending);

    if (
      cpuCanvasCleared &&
      targetWidth > 0 &&
      targetHeight > 0 &&
      composition.renderPassId === renderPassOfClear
    ) {
      this.drawClearedCpuCanvas();
    }
  }

  /**
   * Draws the display sets on the CPU canvas that a resize cleared (a new
   * size of a canvas clears it), in the task of the resize, so that no frame
   * shows the cleared canvas: a resize can come after the frame of the
   * rendering engine and before the browser paints. The engine leaves the
   * viewport out of the draw that ends the resize. On a device without WebGL
   * the engine draws the viewport in its next frame, so it does not draw
   * here. The resize calls it only when nothing drew the view since
   * the clear (a listener of the CAMERA_MODIFIED of the resize, as the sync
   * of a stack labelmap, or a framing written while the element had no
   * size), so a resize draws once.
   */
  private drawClearedCpuCanvas(): void {
    if (this.getUseCustomRenderingPipeline() || !this.drawsOnOwnCanvas()) {
      return;
    }

    this.render();
  }

  /**
   * Keeps the camera of the view through a change of the size of the canvas,
   * as the legacy stack and volume viewports kept theirs: the parallel scale
   * and the focal point stay. Across a change of the width the image keeps
   * its size in pixels and its distance from the centre; across a change of
   * the height it scales with the canvas. The zoom and the pan read after it
   * are against the fit of the new size, as on 5.x. A view with a display
   * area, or with a scale mode other than `fit`, fits the new size as before,
   * as the legacy viewports applied the display area again.
   *
   * @param previousView - The view resolved at the size before the resize.
   * @returns The camera before the resize when the view state changed, so
   *   that the caller fires `CAMERA_MODIFIED` as the legacy `setCamera` did.
   */
  private keepCameraThroughResize(
    previousView: ReturnType<PlanarViewport['getResolvedView']>
  ): ICamera | undefined {
    const { viewState } = this;

    if (
      !previousView ||
      viewState.displayArea ||
      normalizePlanarScaleMode(viewState.scaleMode) !== 'fit'
    ) {
      return;
    }

    const nextView = this.getResolvedView();

    if (!nextView) {
      return;
    }

    const previousHeight = previousView.state.canvasHeight;
    const nextHeight = nextView.state.canvasHeight;

    if (
      previousView.state.canvasWidth === nextView.state.canvasWidth &&
      previousHeight === nextHeight
    ) {
      return;
    }

    const previousParallelScale = previousView.toICamera().parallelScale;
    const nextParallelScale = nextView.toICamera().parallelScale;

    if (
      !(previousParallelScale > 0) ||
      !(nextParallelScale > 0) ||
      !(previousHeight > 0) ||
      !(nextHeight > 0)
    ) {
      return;
    }

    const scaleRatio = nextParallelScale / previousParallelScale;
    const panRatio = nextHeight / previousHeight;
    const [scaleX, scaleY] = nextView.scale;
    const [panX, panY] = previousView.pan;
    const keptView = nextView
      .withScale([scaleX * scaleRatio, scaleY * scaleRatio])
      .withPan([panX * panRatio, panY * panRatio]);

    this.viewState = this.normalizeViewState(keptView.state.viewState);
    this.clearResolvedViewCache();

    return previousView.toICamera() as unknown as ICamera;
  }

  /**
   * Renders the active planar bindings or queues an engine-driven render. A
   * path that draws on the CPU canvas draws here, except while `setDisplaySets`
   * mounts: the draws asked for meanwhile wait, and the viewport draws once
   * when the mount ends, so a mount gives one draw and one IMAGE_RENDERED, as
   * the legacy CPU stack viewport drew once in the frame of the rendering
   * engine. While a stack loads the image of a scroll it draws the image
   * before, so a pan, a zoom, a window or a resize shows at once. The scroll
   * itself asks for no draw until its image is there (`modified`), so it
   * gives one draw with the new image. A GPU path renders through the
   * rendering engine, which draws once in a frame.
   *
   * @param options.interactive - A tool is moving the view. A GPU maximum
   * intensity projection can preview a run of rotations, then redraw at the
   * full sample density when the tool stops.
   */
  render(options?: { interactive?: boolean }): void {
    if (this.isDestroyed) {
      return;
    }

    if (!this.bindings.size) {
      this.viewportStatus = ViewportStatus.NO_DATA;
      this.clearLastPicture();
      return;
    }

    if (this.holdsRenderForRemount() || this.holdsCpuDrawForMount()) {
      return;
    }

    if (options?.interactive) {
      const rendering = this.getCurrentPlanarRendering();
      if (rendering?.renderMode === PlanarRenderModeId.VTK_GPU_VOLUME_SLICE) {
        rendering.onInteraction?.();
      }
    }
    this.setNeedsRender();
    if (this.awaitsFirstImage()) {
      return;
    }
    if (this.drawsOnOwnCanvas()) {
      this.runBeforeDrawTasks();
    }
    this.renderContext.cpu.composition.renderPassId += 1;
    this.drewOutsideEngine = false;

    const drawnByBindings = this.renderBindings();

    // A render path can disable this viewport in a synchronous listener.
    if (this.isDestroyed) {
      return;
    }

    this.answerForRendererContent();

    if (!drawnByBindings) {
      this.requestRenderingEngineRender();
    }

    // The CPU draws synchronously. IMAGE_RENDERED listeners must see the
    // finished frame, including overlays and postprocessing, once per draw.
    if (
      this.drewOutsideEngine &&
      canvasFrameReady(this.renderContext.cpu.context)
    ) {
      this.drewOutsideEngine = false;
      this.drawRendererLinesOnCpuCanvas();
      this.applyCpuSharpeningSmoothing();
      this.setRendered();
      triggerEvent(this.element, Events.IMAGE_RENDERED, {
        element: this.element,
        viewportId: this.id,
        renderingEngineId: this.renderingEngineId,
        viewportStatus: this.viewportStatus,
      });
      if (!this.isDestroyed) {
        this.notifyFidelityStateChanged();
      }
    }
  }

  /**
   * Registers a task that runs right before every draw of this viewport, on
   * the GPU in the frame of the rendering engine and on the CPU in `render`.
   * A tool that makes a layer for the view, as the cut of a labelmap at the
   * plane of the view, brings it up to date there. The view can change after
   * a draw was asked for, and an event of that change can come after the draw,
   * so a layer that follows an event can show the view before for a frame. A
   * task that throws is logged and the draw goes on.
   *
   * @internal
   * @param task - What to run. It asks for no draw.
   * @returns A function that removes the task
   */
  registerBeforeDrawTask(task: () => void): () => void {
    this.beforeDrawTasks.add(task);

    return () => {
      this.beforeDrawTasks.delete(task);
    };
  }

  /**
   * Holds the draws of this viewport while a tool mounts a layer that belongs to
   * a change of the picture, as the labelmap volume of a new slab. The picture
   * before stays until then, and one draw shows both.
   *
   * @internal
   * @returns A function that ends the hold, and draws when a draw was asked for
   */
  holdDraws(): () => void {
    let holds = true;

    this.remountRenderHolds += 1;

    return () => {
      if (holds) {
        holds = false;
        this.releaseRemountRenderHold();
      }
    };
  }

  /**
   * @internal The rendering engine calls it when the WebGL draw of this
   * viewport threw. With the 'auto' render backend the viewport then draws on
   * the CPU (`recordFailedDraw`).
   */
  onDrawFailed(): void {
    recordFailedDraw(this);
  }

  /** @internal Runs the tasks of `registerBeforeDrawTask`. */
  runBeforeDrawTasks(): void {
    this.beforeDrawTasks.forEach((task) => {
      try {
        task();
      } catch (error) {
        log.error('A task before a draw of the viewport failed', error);
      }
    });
  }

  // ====================================================================
  // Protected & private
  // ====================================================================

  /**
   * Takes the last picture off the screen once no display set is left. The
   * canvases keep their pixels until the next draw, and nothing asks for one.
   * The CPU canvas is cleared at once. On the GPU the rendering engine draws
   * the pane without a display set, so the props that an application added to
   * the renderer and the widgets stay. While `setDisplaySets` replaces the
   * display sets, the picture stays until the first draw of the new ones.
   */
  private clearLastPicture(): void {
    if (
      !this.showsPicture ||
      this.bindings.size ||
      this.replacesDisplaySets ||
      this.isDestroyed
    ) {
      return;
    }

    const { canvas, context } = this.renderContext.cpu;

    this.showsPicture = false;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);

    if (!this.drawsOnOwnCanvas()) {
      this.requestRenderingEngineRender();
    }
  }

  /**
   * Applies the sharpening or the smoothing of the source display set to the
   * CPU canvas after the CPU draw step drew the frame with every layer, so
   * the canvas shows what the render passes show on the GPU.
   */
  private applyCpuSharpeningSmoothing(): void {
    const binding = this.getCurrentBinding();
    const { canvas, context } = this.renderContext.cpu;

    if (binding) {
      applyCanvasSharpeningSmoothing(
        canvas,
        context,
        this.getDisplaySetAppearance(binding.data.id)
      );
    }
  }

  /**
   * Draws on the CPU canvas, over the layers of the frame, the props of the
   * vtk.js renderer that the CPU path draws: the props made of lines, such as
   * the cut of a surface (`drawCpuPropLines`), at the camera that the slice
   * was drawn with.
   */
  private drawRendererLinesOnCpuCanvas(): void {
    const camera = this.renderContext.view.activeSourceICamera;
    const viewProps = this.renderContext.vtk.renderer.getViewProps();

    if (!viewProps.length || !camera?.focalPoint || !camera.viewPlaneNormal) {
      return;
    }

    const ownActors = new Set<unknown>(
      this.getActors().map(({ actor }) => actor)
    );
    const props = viewProps.filter((prop) => !ownActors.has(prop));

    if (!props.length) {
      return;
    }

    const { canvas, context } = this.renderContext.cpu;
    const { width, height } = this.getCurrentCanvasDimensions();
    const scaleX = width ? canvas.width / width : 1;
    const scaleY = height ? canvas.height / height : 1;

    drawCpuPropLines(
      context,
      props,
      (point) => {
        const [x, y] = this.worldToCanvas(point);

        return [x * scaleX, y * scaleY];
      },
      { point: camera.focalPoint, normal: camera.viewPlaneNormal }
    );
  }

  /**
   * Answers for the props that the application added to the vtk.js renderer
   * of the viewport, and for its widgets. On the GPU the clipping range of
   * the camera holds every visible prop, so a prop is not cut by the depth
   * of the slice. The CPU path draws the props made of lines
   * (`drawRendererLinesOnCpuCanvas`), and not the other props nor the
   * widgets: the viewport warns once that those do not show, and draws on.
   */
  private answerForRendererContent(): void {
    const { renderer } = this.renderContext.vtk;
    const { renderMode } = this.renderContext.renderPath;

    if (getRenderSurfaceForRenderMode(renderMode) !== 'cpu') {
      this.warnedOfHiddenRendererContent = false;
      fitPlanarCameraClippingRange(renderer);
      return;
    }

    if (this.warnedOfHiddenRendererContent) {
      return;
    }

    const ownActors = new Set<unknown>(
      this.getActors().map(({ actor }) => actor)
    );
    const props = renderer
      .getViewProps()
      .filter((prop) => !ownActors.has(prop) && !isCpuDrawnProp(prop)).length;
    const widgets = this.getWidgets().filter((widget) =>
      widget.getEnabled?.()
    ).length;

    if (!props && !widgets) {
      return;
    }

    this.warnedOfHiddenRendererContent = true;
    log.warn(
      `[PlanarViewport] Viewport ${this.id} draws its slice on the CPU, and the CPU path draws of the vtk.js renderer only the props made of lines: ${props} other prop(s) added with getRenderer() and ${widgets} widget(s) added with addWidget() do not show. Draw the slice on the GPU to show them.`
    );
  }

  /**
   * Adds a line for each reduced labelmap while the acquired frame shows
   * (FIDELITY-STATE-9). The frame draws the source at full resolution, and a
   * labelmap with a reduced texture can then draw a contour of a nearby slice
   * on it. Over the reduced volume slice, the source line already reports the
   * reduction, so a labelmap adds no line there.
   */
  protected override collectFidelityLines(
    display?: FidelityDisplay
  ): FidelityLine[] {
    const lines = super.collectFidelityLines(display);
    const renderings: Partial<PlanarVtkGpuVolumeSliceRendering>[] = [];

    this.forEachBinding((binding) => {
      renderings.push(
        ...((binding.getRenderings?.() ?? [
          binding.rendering,
        ]) as Partial<PlanarVtkGpuVolumeSliceRendering>[])
      );
    });

    if (!renderings.some((rendering) => rendering.showsAcquiredFrame)) {
      return lines;
    }

    const labelmaps = renderings.filter(
      ({ isSegmentationOverlay, voxelQuality, fullGrid }) =>
        isSegmentationOverlay &&
        voxelQuality &&
        fullGrid &&
        isReduced(reductionFactorsOf(voxelQuality.grid, fullGrid))
    );

    return lines.concat(
      fidelityLinesFromBindings(
        display,
        labelmaps.map((rendering) => ({
          record: rendering.voxelQuality,
          fullGrid: rendering.fullGrid,
          reductionCause: rendering.reductionCause,
          label: 'Labelmap',
        }))
      )
    );
  }

  protected override onDestroy(): void {
    this.stopWatchingCanvases();
    eventTarget.removeEventListener(
      Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
      this.onVolumeDimensionGroupChanged
    );
    eventTarget.removeEventListener(
      Events.IMAGE_VOLUME_LOADING_COMPLETED,
      this.onVolumeLoaded
    );
    eventTarget.removeEventListener(
      Events.VOLUME_TEXTURE_LIMITS_CHANGED,
      this.checkTextureRoom
    );
    [...this.gpuSlabHolds.keys()].forEach((displaySetId) =>
      this.endGpuSlabHold(displaySetId)
    );
    this.clearResolvedViewCache();
    this.overlayImageRequests.clear();
    this.beforeDrawTasks.clear();
    this.temporaryImage?.release();
    this.temporaryImage = undefined;
    this.cpuCanvas?.remove();
    this.cpuCanvas = undefined;
    // The next viewport of the element draws on the same canvas and lays its
    // own layers around it.
    this.restoreLayerStyles();
    this.renderContext.vtk.canvas.classList.add(CANVAS_CSS_CLASS);
    this.mountedData.clearSourceDisplaySetId();
    this.renderContext.view.activeSourceICamera = undefined;
  }

  /**
   * Gives the view state to the bindings and draws. A change of the slice
   * alone (`onlyScrolls`) of a stack that still loads the new image changes
   * nothing on the picture, so its draw waits for that image, and
   * CAMERA_MODIFIED names the request as its cause.
   */
  protected override modified(
    previousCamera?: ICamera,
    onlyScrolls = false
  ): void {
    if (this.isDestroyed) {
      return;
    }

    this.updateBindingsCameraState();

    const waitsForImage =
      onlyScrolls && Boolean(this.getSourceBehindItsRequest());

    if (waitsForImage) {
      this.setNeedsRender();
    }

    if (!waitsForImage || this.viewportStatus !== ViewportStatus.LOADING) {
      this.render();
    }

    if (previousCamera) {
      this.triggerCameraModifiedEvent(
        previousCamera,
        waitsForImage ? 'imageRequest' : 'view'
      );
    }
  }

  private disjointCrop?: readonly CropPlane[];

  /** @internal Show the source inside a world box and labelmaps outside it. */
  setDisjointCrop(planes?: readonly CropPlane[]): void {
    if (planes && planes.length !== 6)
      throw new RangeError('A crop box needs six planes');
    this.disjointCrop = planes;
    if (!planes)
      updatePlanarCrop(
        this,
        this.renderContext.cpu.canvas,
        this.getCurrentCanvasDimensions()
      );
    this.render();
  }

  protected override renderBindings(): boolean {
    if (this.isDestroyed) {
      return false;
    }

    if (this.disjointCrop) {
      updatePlanarCrop(
        this,
        this.renderContext.cpu.canvas,
        this.getCurrentCanvasDimensions(),
        this.disjointCrop
      );
    }
    let renderedByAdapter = false;
    const sourceBinding = this.getCurrentBinding();
    const renderBinding = (
      binding: ViewportDataBinding<PlanarDisplaySetAppearance>,
      displaySetId: string
    ) => {
      if (!binding.render) {
        return;
      }

      renderedByAdapter = true;

      try {
        binding.render();
        this.lastRenderPathErrorByDisplaySetId.delete(displaySetId);
      } catch (error) {
        this.reportRenderPathError(error, displaySetId);
      }
    };

    if (sourceBinding) {
      renderBinding(sourceBinding, sourceBinding.data.id);
    }

    // Canvas draws immediately. Match the WebGL depth order without changing
    // mount order or the relative order of layers within either group.
    for (const masks of [false, true]) {
      for (const [displaySetId, binding] of this.bindings) {
        if (
          binding !== sourceBinding &&
          this.isSegmentationOverlayBinding(displaySetId) === masks
        ) {
          renderBinding(binding, displaySetId);
        }
      }
    }

    return renderedByAdapter;
  }

  /**
   * Live render-backend switch: re-runs the render-path decision for every
   * mounted display set and remounts, in place, the ones whose effective
   * render mode changed. The viewport instance, its id, mounted data, view
   * state (slice/zoom/pan), per-display-set appearance, and tool
   * annotations all survive -- addLoadedData re-applies appearance and view
   * state to the rebuilt binding. Display sets pinned via a per-mount
   * renderBackend re-resolve to the same path and are effectively skipped.
   *
   * Called by the global setRenderBackend() fan-out; the
   * rebuild is async but the hook itself is fire-and-forget by contract.
   */
  override updateRenderingPipeline(): void {
    this.startRenderingPipelineUpdate();
  }

  /**
   * Starts a pass of `applyRenderingPipelineUpdate` and keeps it as the
   * pending pass (`pendingRenderPipelineUpdate`, the pass that has not settled
   * yet) until it settles. A pass decides the render mode of a display
   * set before it awaits the data and mounts after, so an appearance change
   * while a pass is pending starts a new pass, which makes the pending one
   * stale and decides again for the final appearance.
   */
  private startRenderingPipelineUpdate(): void {
    const modes = new Map<string, PlanarEffectiveRenderMode>();
    const update = this.applyRenderingPipelineUpdate(modes);

    this.pendingRenderPipelineUpdate = { update, modes };
    void update.finally(() => {
      if (this.pendingRenderPipelineUpdate?.update === update) {
        this.pendingRenderPipelineUpdate = undefined;
      }
    });
  }

  /**
   * One pass of the live remount. The pass first decides and loads the data
   * of every binding, then mounts the bindings whose render mode changes,
   * one after the other. A binding whose decision, load or mount throws
   * keeps its render path and gets the stored appearance
   * (`releaseWithheldSlabAfterError`). From its start to its end it holds the renders of
   * this viewport (`holdsRenderForRemount`), so no frame shows the new source
   * with the old overlays while a mount waits for its data. An overlay that
   * has no backend of its own follows the backend of the render mode that the
   * pass chose for the source, as it follows the mounted source otherwise.
   * Each remounted binding keeps the place of the one it replaces in the draw
   * order (`keepViewPropPlace`). A binding whose render mode stays gets the
   * stored appearance when it drew a withheld slab.
   *
   * The pass also makes the moves from the frame path to the volume path
   * that were asked for (`requestVolumeMove`): see `remountBindings`. A pass
   * that started with such a request and mounted the source again fires
   * `CAMERA_MODIFIED` once when the view changed, after its one render.
   */
  private async applyRenderingPipelineUpdate(
    pendingModes: Map<string, PlanarEffectiveRenderMode>
  ): Promise<void> {
    if (this.isDestroyed) {
      return;
    }

    const swapId = ++this.renderPipelineSwapId;
    const sourceBinding = this.getCurrentBinding();
    const previousCamera = this.volumeMoves.size
      ? this.getResolvedCameraForEvent()
      : undefined;
    let changed = false;

    this.remountRenderHolds += 1;

    try {
      changed = await this.remountBindings(swapId, pendingModes);

      if (changed) {
        this.finishRemount();
        this.moveUnavailableLayers();
      }
    } finally {
      this.releaseRemountRenderHold();
    }

    if (!changed) {
      return;
    }

    if (
      previousCamera &&
      sourceBinding !== this.getCurrentBinding() &&
      !deepEqual(previousCamera, this.getResolvedCameraForEvent())
    ) {
      this.triggerCameraModifiedEvent(previousCamera);
    }

    // The rebuilt render paths replaced this viewport's actors. Announce it so
    // consumers that decorate actors (segmentation representations restyle
    // their labelmap overlays through this) can re-reconcile against the new
    // instances; the swap itself cannot know about them.
    triggerEvent(eventTarget, Events.RENDERING_PIPELINE_CHANGED, {
      renderingEngineId: this.renderingEngineId,
      viewportId: this.id,
    });
  }

  /**
   * Another pane can take the last room for a texture between the decision and
   * the mount of a layer. The layer then takes the path without one.
   */
  private moveUnavailableLayers(): void {
    for (const { rendering } of this.bindings.values()) {
      if (rendering.unavailable) {
        this.checkTextureRoom();
        return;
      }
    }
  }

  /**
   * Decides, loads and mounts the bindings of one pass of
   * `applyRenderingPipelineUpdate`. Returns whether the pass is still the
   * current one and changed a binding.
   *
   * A display set keeps the path that it is mounted on: one on the volume
   * path stays there, and one on the frame path stays on its images
   * whatever its slab and the cache say now, unless its move was asked for
   * (`requestVolumeMove`). An overlay of other images is on its own volume
   * from its mount on when its images form one (`drawsFromOwnVolume`), so a
   * move of the source moves no overlay. A display set that moves is
   * mounted on the volume in place (`moveBindingToVolumePath`). A move that
   * fails keeps the frame path and puts back the orientation that the
   * request replaced.
   */
  private async remountBindings(
    swapId: number,
    pendingModes: Map<string, PlanarEffectiveRenderMode>
  ): Promise<boolean> {
    const isStale = () =>
      swapId !== this.renderPipelineSwapId || this.isDestroyed;
    let changed = false;

    // Remount the source binding first: overlays without an explicit
    // renderBackend inherit the source's mounted backend, so the source must
    // resolve to the new backend before the overlays re-run their decisions
    // (the source is not guaranteed to be first in insertion order after a
    // promoteSourceDisplaySetId).
    const sourceBinding = this.getCurrentBinding();
    const bindingEntries = Array.from(this.bindings.entries());
    const orderedEntries = [
      ...bindingEntries.filter(([, binding]) => binding === sourceBinding),
      ...bindingEntries.filter(([, binding]) => binding !== sourceBinding),
    ];
    const mounts: Array<{
      displaySetId: string;
      binding: ViewportDataBinding<PlanarDisplaySetAppearance>;
      data: LoadedData<PlanarPayload>;
      renderMode: PlanarEffectiveRenderMode;
      reason?: RenderPlanReason;
    }> = [];
    let sourceRenderBackend: EffectiveRenderBackend | undefined;

    for (const [displaySetId, binding] of orderedEntries) {
      if (isStale()) {
        return false;
      }

      // Skip bindings that were removed or replaced (e.g. by a concurrent
      // setDisplaySets) since this pass started.
      if (this.bindings.get(displaySetId) !== binding) {
        continue;
      }

      const mounted = this.mountedDisplaySets.get(displaySetId);

      if (!mounted) {
        continue;
      }

      const { options } = mounted;
      const movesToVolumePath =
        !mounted.onVolumePath && this.volumeMoves.has(displaySetId);

      try {
        const { data, selectedPath } = await this.loadPlanarData(
          displaySetId,
          {
            ...options,
            volumeId: options.volumeId ?? mounted.requestedVolumeId,
            orientation: this.viewState.orientation,
            role: binding.role,
            renderBackend:
              binding === sourceBinding
                ? options.renderBackend
                : (options.renderBackend ?? sourceRenderBackend),
          },
          {
            pendingModes,
            descriptor: mounted.descriptor,
            preferVolumePath: mounted.onVolumePath || movesToVolumePath,
            keepsFramePath: !mounted.onVolumePath && !movesToVolumePath,
          }
        );

        if (binding === sourceBinding) {
          sourceRenderBackend = getRenderBackendForRenderMode(
            selectedPath.renderMode
          );
        }

        if (isStale() || this.bindings.get(displaySetId) !== binding) {
          continue;
        }

        if (selectedPath.renderMode === binding.rendering.renderMode) {
          this.updateRenderPlan(displaySetId, selectedPath);
          this.releaseWithheldSlab(displaySetId, binding);
          this.endVolumeMove(displaySetId, false);
          continue;
        }

        mounts.push({
          displaySetId,
          binding,
          data,
          renderMode: selectedPath.renderMode,
          reason: selectedPath.reason,
        });
      } catch (error) {
        this.reportRenderPathError(error, displaySetId);
        this.releaseWithheldSlabAfterError(displaySetId, binding);
        this.endVolumeMove(displaySetId, false);
      }
    }

    for (const { displaySetId, binding, data, renderMode, reason } of mounts) {
      if (isStale()) {
        return false;
      }

      if (this.bindings.get(displaySetId) !== binding) {
        continue;
      }

      const undoMove =
        isImageRenderMode(binding.rendering.renderMode) &&
        isVolumeRenderMode(renderMode)
          ? this.moveBindingToVolumePath(displaySetId, binding, data)
          : undefined;
      let added = false;

      try {
        const propsBefore = this.getViewProps();
        const appearanceBefore =
          undoMove?.appearanceBefore ??
          this.getAppearanceSnapshot(displaySetId);

        added = await this.addLoadedData(
          displaySetId,
          data,
          { renderMode, role: binding.role },
          () => isStale() || this.bindings.get(displaySetId) !== binding
        );

        if (added) {
          this.keepViewPropPlace(propsBefore, this.bindings.get(displaySetId));
          this.updateRenderPlan(displaySetId, { reason });
          this.notifyAppearanceChangedSince(
            displaySetId,
            'default',
            appearanceBefore
          );
        }

        changed = changed || added;
      } catch (error) {
        this.reportRenderPathError(error, displaySetId);
        this.releaseWithheldSlabAfterError(displaySetId, binding);
      }

      if (undoMove && !added) {
        undoMove.undo();
      }

      if (undoMove && (added || !isStale())) {
        this.endVolumeMove(displaySetId, added);
      }
    }

    return changed && !isStale();
  }

  /**
   * Prepares the mount of a display set that moves from the frame path to
   * the volume path, before its new binding takes the view state and the
   * appearance, so its first draw shows the image on display in its place:
   * - the mount record says that it is on the volume path, with the id of
   *   the volume that it shows;
   * - the overrides of its appearance stay as they are: a window, an invert
   *   or a VOI LUT function that the user or the application set stays on
   *   display, and a key without one takes the default of the volume, the
   *   one of its canonical middle image, in place of the default of the
   *   image on display;
   * - for the source, the slice of the view state becomes the world point of
   *   the image on display, by its place in the volume: the volume sorts its
   *   images by position, so the index of the image can be another. A slice
   *   that a caller gave as a world point meanwhile stays. An orientation
   *   name that the frame path drew as the plane of the images becomes
   *   ACQUISITION, so the volume shows the images as they were shown.
   *
   * @returns The appearance before the move, and a function that puts the
   * mount record and the view state back for a mount that did not bind.
   */
  private moveBindingToVolumePath(
    displaySetId: string,
    binding: ViewportDataBinding<PlanarDisplaySetAppearance>,
    data: LoadedData<PlanarPayload>
  ): {
    appearanceBefore: ReturnType<PlanarViewport['getAppearanceSnapshot']>;
    undo: () => void;
  } {
    const mounted = this.mountedDisplaySets.get(displaySetId);
    const appearanceBefore = this.getAppearanceSnapshot(displaySetId);
    const viewStateBefore = this.viewState;

    if (mounted) {
      this.mountedDisplaySets.set(displaySetId, {
        ...mounted,
        onVolumePath: true,
        options: getMountedOptions(
          { ...mounted.options, volumeId: mounted.requestedVolumeId },
          true,
          data.volumeId
        ),
      });
    }

    if (binding === this.getCurrentBinding()) {
      this.stageViewState(
        this.getViewStateOnVolumePath(mounted?.descriptor, binding, data)
      );
    }

    return {
      appearanceBefore,
      undo: () => {
        if (mounted && this.mountedDisplaySets.has(displaySetId)) {
          this.mountedDisplaySets.set(displaySetId, mounted);
        }

        if (this.bindings.get(displaySetId) === binding) {
          this.clearResolvedViewCache();
          this.viewState = {
            ...this.viewState,
            slice: viewStateBefore.slice,
            orientation: viewStateBefore.orientation,
          };
        }
      },
    };
  }

  /**
   * The slice and the orientation of the view state of a source that moves
   * from the frame path to the volume path (`moveBindingToVolumePath`).
   */
  private getViewStateOnVolumePath(
    dataSet: PlanarDisplaySetDescriptor | undefined,
    binding: ViewportDataBinding<PlanarDisplaySetAppearance>,
    data: LoadedData<PlanarPayload>
  ): Partial<PlanarViewState> {
    const { slice, orientation } = this.viewState;
    const patch: Partial<PlanarViewState> = {};
    const frameData = binding.data as LoadedData<PlanarPayload>;
    const imageId = frameData.imageIds[this.getCurrentImageIdIndex()];
    const volumeImageIdIndex = data.imageVolume?.imageIds?.indexOf(imageId);
    const sliceWorldPoint =
      data.imageVolume && volumeImageIdIndex >= 0
        ? getVolumeImageIdIndexWorldPoint(data.imageVolume, volumeImageIdIndex)
        : (this.getResolvedCameraForEvent()?.focalPoint as Point3 | undefined);

    if (
      dataSet &&
      typeof orientation === 'string' &&
      defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        dataSet,
        orientation
      )
    ) {
      patch.orientation = OrientationAxis.ACQUISITION;
    }

    if (slice?.kind !== 'volumePoint' && sliceWorldPoint) {
      patch.slice = {
        kind: 'volumePoint',
        sliceWorldPoint: data.imageVolume
          ? getPointOfTurnedView(
              data.imageVolume,
              patch.orientation ?? orientation,
              sliceWorldPoint
            )
          : ([...sliceWorldPoint] as Point3),
      };
    }

    return patch;
  }

  /**
   * Ends the request that moves a display set to the volume path, once a
   * pass has moved it or failed. A source that moved goes to the view
   * reference that asked for the move. A move that failed puts back the
   * orientation that the request replaced, when the view state still has no
   * volume to show it.
   */
  private endVolumeMove(displaySetId: string, moved: boolean): void {
    const move = this.volumeMoves.get(displaySetId);

    if (!move) {
      return;
    }

    this.volumeMoves.delete(displaySetId);

    if (displaySetId !== this.getSourceDisplaySetId()) {
      return;
    }

    if (moved && move.viewReference) {
      this.viewReferences.setViewReference(move.viewReference);
      return;
    }

    if (
      !moved &&
      Object.prototype.hasOwnProperty.call(move, 'orientationBefore')
    ) {
      this.stageViewState({ orientation: move.orientationBefore });
    }
  }

  /**
   * Brings the viewport up to date after a pass changed its bindings. The
   * render that it asks for is held until the pass releases its hold.
   */
  private finishRemount(): void {
    // Re-assert the source binding's render mode: every remounted path
    // activated its own mode while mounting, so with mixed CPU/GPU bindings
    // the last mount, not the source, may have won the canvas-visibility
    // toggle.
    const sourceRenderMode = this.getCurrentPlanarRendering()?.renderMode;

    if (sourceRenderMode) {
      this.renderContext.display.activateRenderMode(sourceRenderMode);
    }

    this.clearResolvedViewCache();
    this.updateBindingsCameraState();
    this.render();
  }

  /**
   * Gives a binding the stored appearance when it drew a withheld slab
   * (`setAppearanceState`) and keeps its render mode after all. Its entry of
   * the render plan then reads the stored slab.
   */
  private releaseWithheldSlab(
    displaySetId: string,
    binding: ViewportDataBinding<PlanarDisplaySetAppearance>
  ): void {
    if (!this.withheldSlabByBinding.has(binding)) {
      return;
    }

    this.withheldSlabByBinding.delete(binding);

    const props = this.getAppliedAppearance(displaySetId);

    if (props !== undefined) {
      binding.updateAppearance(props);
      this.render();
    }

    this.updateRenderPlan(displaySetId);
  }

  /**
   * Gives the mounted binding of a display set the stored appearance after
   * its remount failed, so the render path that works draws the new slab and
   * no binding keeps a withheld slab.
   */
  private releaseWithheldSlabAfterError(
    displaySetId: string,
    binding: ViewportDataBinding<PlanarDisplaySetAppearance>
  ): void {
    if (!this.isDestroyed && this.bindings.get(displaySetId) === binding) {
      this.releaseWithheldSlab(displaySetId, binding);
    }
  }

  /** The view props of the vtk renderer of this viewport, as a copy. */
  private getViewProps(): unknown[] {
    const renderer = this.renderContext.vtk.renderer;

    return typeof renderer?.getViewProps === 'function'
      ? [...renderer.getViewProps()]
      : [];
  }

  /**
   * Puts the vtk actors of a remounted binding in the place that the actors
   * of the binding it replaced had in the renderer (`getRemountedViewPropOrder`).
   * Without this the new actors are drawn last, and an overlay drawn before
   * them hides them where it writes depth.
   */
  private keepViewPropPlace(
    propsBefore: unknown[],
    binding: ViewportDataBinding<PlanarDisplaySetAppearance> | undefined
  ): void {
    const order = getRemountedViewPropOrder(
      propsBefore,
      this.getViewProps(),
      getBindingActors(binding)
    );

    if (order) {
      applyViewPropOrder(this.renderContext.vtk.renderer, order);
    }
  }

  /**
   * Ends the render hold of one remount pass. The last pass to end renders
   * once when a render was asked for meanwhile.
   */
  private releaseRemountRenderHold(): void {
    this.remountRenderHolds = Math.max(0, this.remountRenderHolds - 1);

    if (this.remountRenderHolds || !this.renderHeldByRemount) {
      return;
    }

    this.renderHeldByRemount = false;
    this.render();
  }

  /**
   * @internal Whether a remount pass, or the load of the first image of a
   * mount, holds the renders of this viewport. A rendering engine asks this
   * before it draws a frame, because a frame it draws on its own
   * (`renderViewports`, a resize) does not pass through `render`. A held
   * viewport is left out of that frame and renders once by itself when the
   * hold ends.
   */
  deferRenderWhileHeld(): boolean {
    if (!this.remountRenderHolds) {
      return this.awaitsFirstImage();
    }

    this.renderHeldByRemount = true;

    return true;
  }

  /**
   * Whether a remount pass holds the renders of this viewport. A render asked
   * for meanwhile is marked and done when the hold ends.
   */
  private holdsRenderForRemount(): boolean {
    if (!this.remountRenderHolds) {
      return false;
    }

    this.renderHeldByRemount = true;
    this.setNeedsRender();

    return true;
  }

  /**
   * Whether a mount holds the draw of a CPU path: the newest mount, and the
   * commit that runs, which a newer mount does not stop. A draw asked for
   * meanwhile is marked and done once when both have ended.
   */
  private holdsCpuDrawForMount(): boolean {
    if (
      (this.mountCpuDrawHoldRequestId === undefined && !this.mountCommit) ||
      !this.drawsOnOwnCanvas()
    ) {
      return false;
    }

    this.cpuDrawHeldByMount = true;
    this.setNeedsRender();

    return true;
  }

  /**
   * Ends the CPU draw hold of the mount of `requestId`, when that mount still
   * holds it, and draws once when a draw was asked for meanwhile and neither
   * a newer mount nor a commit holds the draw. A mount that a newer one
   * replaced ends without a change. The mount of a commit calls this after
   * its commit, so the draw comes when the last hold ends.
   */
  private releaseMountCpuDrawHold(requestId: number): void {
    if (requestId === this.mountCpuDrawHoldRequestId) {
      this.mountCpuDrawHoldRequestId = undefined;
    }

    if (
      this.mountCpuDrawHoldRequestId !== undefined ||
      this.mountCommit ||
      !this.cpuDrawHeldByMount
    ) {
      return;
    }

    this.cpuDrawHeldByMount = false;
    this.render();
  }

  /**
   * Whether the volume slice path of `displaySetId` may draw the acquired frames
   * (`PlanarRenderPathDecisionService.canDrawAcquiredFrames`). The render path
   * reads this at each change of the view or the appearance.
   */
  private canDrawAcquiredFrames(displaySetId: string): boolean {
    const binding = this.bindings.get(displaySetId);
    const mounted = this.mountedDisplaySets.get(displaySetId);

    if (!binding || !mounted) {
      return false;
    }

    return defaultPlanarRenderPathDecisionService.canDrawAcquiredFrames(
      mounted.descriptor,
      this.getRenderPathDecisionOptions(
        displaySetId,
        {
          ...mounted.options,
          role: binding.role,
        },
        this.viewState.orientation
      )
    );
  }

  /**
   * The inputs of the render-path decision for one display set, with the
   * stored appearance of the display set, or the given one. A mount gives
   * the stored appearance with its option `appearance` over it, so a slab
   * that the mount asks for chooses the path of the first draw.
   *
   * Only the source may draw the acquired frames of a reduced volume.
   */
  private getRenderPathDecisionOptions(
    displaySetId: string,
    options: PlanarMountOptions,
    orientation: PlanarViewState['orientation'],
    appearance = this.getAppearanceState(displaySetId)
  ): PlanarRenderPathDecisionOptions {
    // resize() sizes the CPU canvas in device pixels for both backends.
    // The context pool sizes the VTK canvas only when it copies a frame.
    const canvas = this.renderContext.cpu.canvas;
    return {
      orientation,
      screenPixels: canvas ? canvas.width * canvas.height : undefined,
      volumeId: options.volumeId,
      // Per-mount backend pin/override. Overlays without an explicit pin
      // follow the source binding's mounted backend rather than the global
      // configuration; only then does the global renderBackend decide.
      renderBackend:
        options.renderBackend ??
        this.getInheritedOverlayRenderBackend(options.role),
      preferAcquiredFrames: options.role === 'source',
      slabThickness: appearance?.slabThickness,
      blendMode: appearance?.blendMode,
      textureMode: options.textureMode,
      renderingEngineId: this.renderingEngineId,
      drawFailed: hasFailedDraw(this),
      viewportId: this.id,
      dimensionGroupNumber: this.viewState.dimensionGroupNumber,
      role: options.role,
      holdsGpuSlab: this.gpuSlabHolds.has(displaySetId),
    };
  }

  /**
   * Emits the RENDER_PATH_ERROR degradation signal (and logs) for a render
   * path that threw while mounting or rendering. Repeated identical failures
   * for a display set are reported once so a per-frame render error does not
   * flood the event bus; a successful render of that display set clears the
   * record, so a genuine failure after a recovery is reported again.
   * Applications listen for this to offer a backend switch.
   */
  private reportRenderPathError(error: unknown, displaySetId?: string): void {
    const message = error instanceof Error ? error.message : String(error);
    const errorKey = displaySetId ?? '';

    if (this.lastRenderPathErrorByDisplaySetId.get(errorKey) === message) {
      return;
    }

    this.lastRenderPathErrorByDisplaySetId.set(errorKey, message);
    log.error('[PlanarViewport] Render path error', displaySetId ?? '', error);
    triggerEvent(eventTarget, Events.RENDER_PATH_ERROR, {
      renderingEngineId: this.renderingEngineId,
      viewportId: this.id,
      displaySetId,
      error,
    });
  }

  /**
   * Runs a task at the start of the next frame of the rendering engine of
   * this viewport (`runBeforeNextRender`), or at the next animation frame
   * when the engine has no such frame.
   */
  private scheduleBeforeRender(task: () => void): () => void {
    const renderingEngine = renderingEngineCache.get(this.renderingEngineId) as
      | { runBeforeNextRender?: (task: () => void) => () => void }
      | undefined;

    if (renderingEngine?.runBeforeNextRender) {
      return renderingEngine.runBeforeNextRender(task);
    }

    const frameId = requestAnimationFrame(() => task());

    return () => cancelAnimationFrame(frameId);
  }

  /**
   * Draws this viewport into its WebGL context without showing it and
   * without an event (`prepareViewport` of the rendering engine), so that
   * vtk.js builds the GL resources of what it shows.
   *
   * @returns false when the engine drew nothing
   */
  private drawWithoutShowing(): boolean {
    const renderingEngine = renderingEngineCache.get(this.renderingEngineId) as
      | { prepareViewport?: (viewportId: string) => boolean }
      | undefined;

    return renderingEngine?.prepareViewport?.(this.id) ?? false;
  }

  private requestRenderingEngineRender(): void {
    if (this.holdsRenderForRemount()) {
      return;
    }

    const renderingEngine = renderingEngineCache.get(this.renderingEngineId);

    if (renderingEngine) {
      renderingEngine.renderViewport(this.id);
    }
  }

  /**
   * A mount that moves the pane from the CPU to the GPU, or back, shows its
   * other canvas at once, and the first draw comes later. That canvas still has
   * the last frame that was drawn on it, which can be of another display set.
   * It takes the picture that the pane shows, so a change of the backend looks
   * like any other mount.
   */
  private carryPictureOver(renderMode: PlanarEffectiveRenderMode): void {
    const surface = getRenderSurfaceForRenderMode(renderMode);
    const { cpu, renderPath, vtk } = this.renderContext;

    if (
      surface === getRenderSurfaceForRenderMode(renderPath.renderMode) ||
      (this.bindings.size && !this.remountRenderHolds)
    ) {
      return;
    }

    const [shown, next] =
      surface === 'cpu' ? [vtk.canvas, cpu.canvas] : [cpu.canvas, vtk.canvas];
    const context = next.getContext('2d');

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, next.width, next.height);
    if (this.showsPicture && shown.width && shown.height) {
      context.globalAlpha = 1;
      context.drawImage(shown, 0, 0, next.width, next.height);
    }
    context.restore();
  }

  private setRenderModeVisibility(
    renderMode: PlanarEffectiveRenderMode,
    cpuCanvas: HTMLCanvasElement,
    vtkCanvas: HTMLCanvasElement
  ): void {
    const useCPUCanvas = getRenderSurfaceForRenderMode(renderMode) === 'cpu';
    const viewportElement = this.element.querySelector(
      '.viewport-element'
    ) as HTMLDivElement | null;

    cpuCanvas.style.display = useCPUCanvas ? '' : 'none';
    cpuCanvas.style.pointerEvents = useCPUCanvas ? 'auto' : 'none';
    vtkCanvas.style.display = useCPUCanvas ? 'none' : '';
    cpuCanvas.classList.toggle(CANVAS_CSS_CLASS, useCPUCanvas);
    vtkCanvas.classList.toggle(CANVAS_CSS_CLASS, !useCPUCanvas);

    if (viewportElement) {
      viewportElement.style.pointerEvents = useCPUCanvas ? 'none' : '';
    }
  }

  /**
   * Gives the view state to every binding, the source first, and updates the
   * render plan of each layer, whose `reslice` follows the plane of the view.
   */
  protected updateBindingsCameraState(): void {
    const currentBinding = this.getCurrentBinding();

    if (currentBinding) {
      currentBinding.applyViewState(this.viewState);
    } else {
      this.renderContext.view.activeSourceICamera = undefined;
    }

    this.forEachBinding((binding) => {
      if (binding !== currentBinding) {
        binding.applyViewState(this.viewState);
      }
    });

    for (const displaySetId of this.bindings.keys()) {
      this.updateRenderPlan(displaySetId);
    }
  }

  /**
   * Gives the view state again to the overlays drawn from their volume,
   * after the source drawn from its images placed a new image: such an
   * overlay is cut at the plane of the camera of the source
   * (`drawsFromOwnVolume`), which reaches that image when the image is shown,
   * after `updateBindingsCameraState` asked for it.
   */
  private applyViewStateToVolumeOverlays(): void {
    const currentBinding = this.getCurrentBinding();

    this.forEachBinding((binding) => {
      if (
        binding !== currentBinding &&
        isVolumeRenderMode(binding.rendering.renderMode)
      ) {
        binding.applyViewState(this.viewState);
      }
    });
  }

  private resizeBindingsWithActiveFirst(): void {
    const currentBinding = this.getCurrentBinding();

    currentBinding?.resize?.();

    this.forEachBinding((binding) => {
      if (binding !== currentBinding) {
        binding.resize?.();
      }
    });
  }

  private getActiveImageIdIndex(): number {
    const binding = this.getCurrentBinding();

    // For volume-slice content, derive the index from the resolved view (the
    // current camera/projection) rather than the stored scalar — mirroring
    // legacy VolumeViewport.getSliceIndex, which reads the camera focal point as
    // the single source of truth. rendering.currentImageIdIndex tracks the
    // camera on each render but can lag a post-mount camera carry (e.g. the
    // layout-selector MPR restoring the prior stack slice via setViewReference),
    // which would decouple the scrollbar/scroll index from the rendered slice.
    // Falls back to the stored scalar when no resolved view is available.
    if (readContentMode(this) === 'volume') {
      const resolvedImageIdIndex =
        this.getResolvedView()?.state?.currentImageIdIndex;
      if (typeof resolvedImageIdIndex === 'number') {
        return resolvedImageIdIndex;
      }
    }

    if (
      readContentMode(this) === 'stack' &&
      this.viewState.slice?.kind === 'stackIndex'
    ) {
      return this.viewState.slice.imageIdIndex;
    }

    const currentImageIdIndex = (
      binding?.rendering as { currentImageIdIndex?: number } | undefined
    )?.currentImageIdIndex;

    if (typeof currentImageIdIndex === 'number') {
      return currentImageIdIndex;
    }

    return this.viewState.slice?.kind === 'stackIndex'
      ? this.viewState.slice.imageIdIndex
      : 0;
  }

  protected getMaxImageIdIndex(): number {
    const binding = this.getCurrentBinding();
    const maxImageIdIndex = (
      binding?.rendering as { maxImageIdIndex?: number } | undefined
    )?.maxImageIdIndex;

    if (typeof maxImageIdIndex === 'number') {
      return maxImageIdIndex;
    }

    return Math.max(0, this.getImageIds().length - 1);
  }

  private getVolumeSliceWorldPointForImageIdIndex(
    imageIdIndex: number
  ): Point3 | undefined {
    const sliceBasis = this.getResolvedView({
      sliceIndex: imageIdIndex,
    })?.getSliceBasis();
    const sliceWorldPoint = sliceBasis?.sliceCenterWorld;

    return sliceWorldPoint ? ([...sliceWorldPoint] as Point3) : undefined;
  }

  private getPlanarData(): LoadedData<PlanarPayload> | undefined {
    return this.getCurrentPlanarData();
  }

  protected getCurrentBinding() {
    return this.mountedData.getCurrentBinding();
  }

  /**
   * Tears down currently-mounted data ahead of a `setDisplaySets` replace, but
   * preserves externally-managed segmentation overlays when the source is being
   * re-set to the same display set on the same path.
   *
   * The segmentation display tool mounts labelmap overlays out-of-band (via
   * `addDisplaySet`), so a full teardown on every `setDisplaySets` would blank a
   * hydrated segmentation whenever the source is re-applied (e.g. when an
   * application re-runs its viewport-data sync). When the source changes (or no
   * source is being set), everything is removed so a stale segmentation cannot
   * leak across datasets. The path counts too: one display set is drawn from
   * its images or from its volume under the same id, and the labelmap of
   * images is drawn as images, that of a volume as a volume, so a source
   * that `setDisplaySets` mounts on the other path drops them as well (a
   * move in place, `ensureVolume`, keeps them). The overlays to keep are found before any
   * binding goes: the removal of the source makes the first binding left the
   * source, which would then no longer count as an overlay.
   */
  private removeReplaceableData(
    mounts: Array<{ displaySetId: string; options: PlanarMountOptions }>,
    loaded: PlanarDataLoad[]
  ): void {
    const nextSourceIndex = Math.max(
      0,
      mounts.findIndex(({ options }) => options.role === 'source')
    );
    const nextSourceId = mounts[nextSourceIndex]?.displaySetId;
    const nextSourceRenderMode =
      loaded[nextSourceIndex]?.selectedPath.renderMode;
    const sourceDisplaySetId = this.getSourceDisplaySetId();
    const preserveSegmentationOverlays =
      nextSourceId !== undefined &&
      nextSourceId === sourceDisplaySetId &&
      nextSourceRenderMode !== undefined &&
      isVolumeRenderMode(nextSourceRenderMode) ===
        this.mountedDisplaySets.get(sourceDisplaySetId)?.onVolumePath;

    const displaySetIds = Array.from(this.bindings.keys());
    const kept = new Set(
      preserveSegmentationOverlays
        ? displaySetIds.filter((displaySetId) =>
            this.isSegmentationOverlayBinding(displaySetId)
          )
        : []
    );

    for (const displaySetId of displaySetIds) {
      if (!kept.has(displaySetId)) {
        this.removeDisplaySetBinding(displaySetId);
      }
    }
  }

  /**
   * Returns whether a mounted binding is an externally-managed segmentation
   * overlay: an overlay-role binding whose descriptor, as its mount read it,
   * references a segmentation.
   */
  private isSegmentationOverlayBinding(displaySetId: string): boolean {
    if (this.getDisplaySetRole(displaySetId) !== 'overlay') {
      return false;
    }

    return (
      this.mountedDisplaySets.get(displaySetId)?.descriptor.reference?.kind ===
      'segmentation'
    );
  }

  /**
   * The descriptor of a display set: as its mount read it when it is
   * mounted, else as it is registered now (for a question about a mount
   * that has not happened).
   */
  private getDescriptor(
    displaySetId: string
  ): PlanarDisplaySetDescriptor | undefined {
    const mounted = this.mountedDisplaySets.get(displaySetId);

    if (mounted) {
      return mounted.descriptor;
    }

    const dataSet = getVolumeOrImageDisplaySet(displaySetId);

    return isPlanarDisplaySetDescriptor(dataSet) ? dataSet : undefined;
  }

  /**
   * Reads the registration of a display set for a mount, once, and gives a
   * copy that the mount keeps. A display set that is not registered, or
   * whose descriptor a planar viewport cannot show, fails the mount with the
   * message of `displaySetShapeError`. A descriptor that still carries
   * `initialImageIdIndex` fails it too: that index is a mount option.
   */
  private readRegisteredDescriptor(
    displaySetId: string
  ): PlanarDisplaySetDescriptor {
    const dataSet = getVolumeOrImageDisplaySet(displaySetId);

    if (!isPlanarDisplaySetDescriptor(dataSet)) {
      throw displaySetShapeError(
        'PlanarViewport',
        displaySetId,
        'imageIds or volumeId of a cached volume'
      );
    }

    if (dataSet.initialImageIdIndex !== undefined) {
      throw new Error(
        `[PlanarViewport] The display set "${displaySetId}" is registered with ` +
          `initialImageIdIndex, which is a mount option: remove it from the ` +
          `descriptor and pass it on the mount, ` +
          `setDisplaySets({ displaySetId, options: { initialImageIdIndex } })`
      );
    }

    return { ...dataSet, imageIds: [...dataSet.imageIds] };
  }

  /** Puts back the mount record that a mount which did not bind replaced. */
  private restoreMountedDisplaySet(
    displaySetId: string,
    mounted: PlanarMountedDisplaySet | undefined
  ): void {
    if (mounted) {
      this.mountedDisplaySets.set(displaySetId, mounted);
    } else {
      this.mountedDisplaySets.delete(displaySetId);
    }
  }

  /**
   * Choose a render path and load the data. A provider can create the
   * cached volume during loading. Check its pixel type and dimensions
   * again before selecting the texture. Both renderers use the same data.
   *
   * With `context.loaded`, what this gave for the display set before
   * `setDisplaySets` removed the shown display sets, it gives that again
   * when the inputs from the mounted display sets are the same
   * (`hasSameMountInputs`) and the configuration gives the same backend as at
   * that decision (a `setRenderBackend` meanwhile changes it), so the
   * decision runs once. Else it decides again, and data that was loaded for
   * the volume path keeps that path. It takes the loaded data with the
   * render mode of the new decision in place of a load; only when the new
   * decision moves a display set that was loaded as images to the volume
   * path (a slab that came meanwhile) it loads again. With `loaded` it reads
   * the registration that the load had, so a registration that goes or
   * changes after the load does not count.
   *
   * Without `loaded` it reads the registration once (`context.descriptor`,
   * which a remount of a mounted display set gives in its place) and gives
   * it to the data provider with the `initialImageIdIndex` of the options.
   * The decision takes the mount option `appearance` over the stored
   * appearance, so a slab that the mount asks for chooses the path. The
   * context says what the viewport knows beside the options: whether the
   * display set keeps or takes the volume path, or keeps the frame path
   * (`PlanarDataLoadContext`). An overlay of other images prefers the volume
   * path whatever the path of the source (`drawsFromOwnVolume`).
   */
  private async loadPlanarData(
    displaySetId: string,
    options: PlanarMountOptions,
    context: PlanarDataLoadContext = {}
  ): Promise<PlanarDataLoad> {
    const { loaded } = context;
    const dataSet =
      loaded?.dataSet ??
      context.descriptor ??
      this.readRegisteredDescriptor(displaySetId);
    const resolvedOrientation = this.resolveRequestedOrientation(
      options.orientation,
      dataSet.imageIds
    );
    const storedAppearance = this.getAppearanceState(displaySetId);
    const preferVolumePath = loaded
      ? loaded.decisionOptions.preferVolumePath
      : Boolean(context.preferVolumePath) ||
        drawsFromOwnVolume(dataSet, options.role);
    const decisionOptions: PlanarRenderPathDecisionOptions = {
      ...this.getRenderPathDecisionOptions(
        displaySetId,
        options,
        resolvedOrientation,
        options.appearance
          ? { ...(storedAppearance ?? {}), ...options.appearance }
          : storedAppearance
      ),
      preferVolumePath,
    };

    // A slab requested on acquired frames may have been stored even when
    // the images could not form a volume. Reopening the same frames should
    // still work. An explicit slab on this mount keeps its usual validation.
    if (
      decisionOptions.slabThickness &&
      options.appearance?.slabThickness === undefined &&
      !preferVolumePath &&
      defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        dataSet,
        resolvedOrientation,
        decisionOptions
      ) &&
      !defaultPlanarRenderPathDecisionService.canMoveToVolumePath(
        dataSet,
        decisionOptions
      )
    ) {
      decisionOptions.slabThickness = undefined;
    }

    const renderBackend = getEffectiveRenderBackend(
      decisionOptions.renderBackend,
      this.renderingEngineId
    );

    if (
      loaded &&
      loaded.renderBackend === renderBackend &&
      hasSameMountInputs(loaded.decisionOptions, decisionOptions)
    ) {
      return loaded;
    }

    const loadedOnVolumePath =
      !!loaded && isVolumeRenderMode(loaded.selectedPath.renderMode);
    // addImages supplies an already sampled layer. An orientation inherited
    // from the viewport must not turn that one frame into a 3D texture.
    const selectedPath =
      context.keepsFramePath || (options.role === 'overlay' && dataSet.image)
        ? defaultPlanarRenderPathDecisionService.selectFramePath(
            dataSet,
            decisionOptions
          )
        : selectPlanarRenderPath(
            dataSet,
            loadedOnVolumePath
              ? { ...decisionOptions, preferVolumePath: true }
              : decisionOptions
          );
    context.pendingModes?.set(displaySetId, selectedPath.renderMode);
    const data: LoadedData<PlanarPayload> =
      loaded &&
      isVolumeRenderMode(selectedPath.renderMode) === loadedOnVolumePath
        ? { ...loaded.data, renderMode: selectedPath.renderMode }
        : await (this.dataProvider as PlanarDataProvider).load(displaySetId, {
            acquisitionOrientation: selectedPath.acquisitionOrientation,
            orientation: resolvedOrientation,
            renderMode: selectedPath.renderMode,
            volumeId: selectedPath.volumeId,
            initialImageIdIndex:
              options.initialImageIdIndex ??
              getImageIdIndexOfInitialViewReference(dataSet.imageIds, options),
            descriptor: dataSet,
          });
    if (data.image) {
      noteImageTextureSize(data.image);
    }

    const { renderMode, reason } = isVolumeRenderMode(selectedPath.renderMode)
      ? defaultPlanarRenderPathDecisionService.selectVolumeRenderModeForDataSet(
          dataSet,
          decisionOptions
        )
      : defaultPlanarRenderPathDecisionService.selectImageRenderMode(
          dataSet,
          decisionOptions
        );

    context.pendingModes?.set(displaySetId, renderMode);
    if (renderMode === selectedPath.renderMode) {
      return {
        dataSet,
        data,
        selectedPath: { ...selectedPath, reason },
        resolvedOrientation,
        decisionOptions,
        renderBackend,
      };
    }

    return {
      dataSet,
      data: { ...data, renderMode },
      selectedPath: { ...selectedPath, renderMode, reason },
      resolvedOrientation,
      decisionOptions,
      renderBackend,
    };
  }

  /**
   * Backend an overlay mount inherits when it carries no explicit
   * renderBackend: the source binding's mounted backend. Source and overlays
   * must render through the same backend -- each backend draws to its own
   * canvas and skips the other's actors -- and the source may be pinned
   * per-mount to a backend that differs from the global configuration.
   * Returns undefined for source mounts (they resolve on their own) and when
   * no source is mounted yet, leaving the global configuration to decide.
   */
  private getInheritedOverlayRenderBackend(
    role: PlanarMountOptions['role']
  ): EffectiveRenderBackend | undefined {
    if (role === 'source') {
      return undefined;
    }

    return getRenderBackendForRenderMode(
      this.getCurrentPlanarRendering()?.renderMode
    );
  }

  private applyLoadedPlanarViewState(
    resolvedOrientation: PlanarViewState['orientation'],
    planarData: PlanarPayload,
    selectedPath: SelectedPlanarRenderPath
  ): void {
    const isVolumePath = isVolumeRenderMode(selectedPath.renderMode);
    // Matching the acquisition affects the opening slice, but must never
    // erase the requested patient axis in a saved or reused view state.
    const openingOrientation = normalizePlanarOrientation(
      resolvedOrientation,
      selectedPath.acquisitionOrientation,
      isVolumePath ? planarData.imageVolume : undefined
    );
    const slice = isVolumePath
      ? this.createInitialVolumeSliceState(
          planarData,
          selectedPath.renderMode,
          openingOrientation
        )
      : {
          kind: 'stackIndex' as const,
          // A stack opens at slice 0 when no initial index was requested.
          imageIdIndex: planarData.initialImageIdIndex ?? 0,
        };

    this.clearResolvedViewCache();
    this.viewState = this.normalizeViewState({
      ...this.viewState,
      slice,
      orientation: resolvedOrientation,
    });
  }

  private createInitialVolumeSliceState(
    planarData: PlanarPayload,
    renderMode: PlanarEffectiveRenderMode,
    orientation: PlanarViewState['orientation']
  ): PlanarViewState['slice'] {
    if (!planarData.imageVolume) {
      return;
    }

    const { height, width } = this.getCurrentCanvasDimensions();
    const createSliceBasis =
      getRenderSurfaceForRenderMode(renderMode) === 'cpu'
        ? createPlanarCpuVolumeSliceBasis
        : createPlanarVolumeSliceBasis;
    // The acquisition orientation honors an explicitly carried initial slice but
    // otherwise opens on the legacy middle slice, like the reformatted
    // (sagittal/coronal) orientations. "No slice requested" now propagates as
    // undefined all the way from the data provider (it no longer defaults to 0),
    // so we can pass the index through directly: undefined -> middle, while a
    // real carried slice - including an explicit 0 - is honored instead of being
    // collapsed to center.
    const initialImageIdIndex =
      orientation === OrientationAxis.ACQUISITION
        ? planarData.initialImageIdIndex
        : undefined;

    // An explicit initial slice indexes payload.imageIds (= the volume's
    // imageId list), so anchor it at that slice's exact IJK center. Feeding the
    // index into the slice basis instead would count it in camera order — the
    // acquisition normal is the negated scan axis — and open on the mirrored
    // slice.
    if (typeof initialImageIdIndex === 'number') {
      const sliceWorldPoint = getVolumeImageIdIndexWorldPoint(
        planarData.imageVolume,
        initialImageIdIndex
      );

      if (sliceWorldPoint) {
        return {
          kind: 'volumePoint',
          sliceWorldPoint,
        };
      }
    }

    const { sliceBasis } = createSliceBasis({
      canvasHeight: height,
      canvasWidth: width,
      imageIdIndex: initialImageIdIndex,
      imageVolume: planarData.imageVolume,
      orientation,
    });

    return {
      kind: 'volumePoint',
      sliceWorldPoint: [...sliceBasis.sliceCenterWorld] as Point3,
    };
  }

  /**
   * The orientation that the data set options or the viewport options ask
   * for, or the acquisition plane, by the one rule of `resolveOrientation`.
   * With the images of the data, a reformat name becomes their view vectors.
   */
  private resolveRequestedOrientation(
    orientation?: PlanarMountOptions['orientation'],
    imageIds?: string[]
  ): PlanarViewState['orientation'] {
    return this.resolveOrientation(
      (orientation ?? (this.defaultOptions.orientation as PlanarOrientation)) ||
        OrientationAxis.ACQUISITION,
      imageIds
    );
  }

  /**
   * The orientation that the view state keeps for an orientation that a
   * caller asks for. It is the one rule for the orientation option of a
   * display set and of the viewport, for `setOrientation` and for
   * `setViewState({ orientation })`.
   *
   * ACQUISITION, AXIAL, CORONAL, SAGITTAL and view vectors stay as given. A
   * reformat name becomes the view vectors of the images: their axes matched
   * to the patient axis of the name. REFORMAT takes the patient axis closest
   * to `viewPlaneNormal`, the view on display, and without one the axis
   * closest to the acquisition. For images without an image orientation a
   * name becomes its patient axis, and REFORMAT the acquisition plane.
   */
  private resolveOrientation(
    orientation: PlanarOrientation | undefined,
    imageIds?: string[],
    viewPlaneNormal?: Point3
  ): PlanarViewState['orientation'] {
    if (
      typeof orientation !== 'string' ||
      !isReformatOrientation(orientation)
    ) {
      return clonePlanarOrientation(orientation) || OrientationAxis.ACQUISITION;
    }

    return (
      getReformatVectorsOfImages(orientation, imageIds, viewPlaneNormal) ??
      getBaseReformatOrientation(orientation) ??
      OrientationAxis.ACQUISITION
    );
  }

  /**
   * The orientation of the view state after `setViewState` or
   * `setOrientation` gave one: the orientation by the rule of
   * `resolveOrientation`, with the view on display for REFORMAT. For a source
   * that is drawn from its images, an orientation that is not the plane of
   * those images (`showsPlaneOfImages`) asks for the move of the source to
   * the volume (`requestVolumeMove`), which the caller starts; when the
   * images cannot move, the state keeps the orientation that it has.
   */
  private resolveNextOrientation(
    orientation: PlanarOrientation | undefined
  ): PlanarViewState['orientation'] {
    const sourceDisplaySetId = this.getSourceDisplaySetId();
    const resolved = this.resolveOrientation(
      orientation,
      this.getImageIds(),
      this.getResolvedCameraForEvent()?.viewPlaneNormal
    );
    const mounted = sourceDisplaySetId
      ? this.mountedDisplaySets.get(sourceDisplaySetId)
      : undefined;

    if (
      !mounted ||
      mounted.onVolumePath ||
      !this.bindings.has(sourceDisplaySetId) ||
      defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        mounted.descriptor,
        resolved
      )
    ) {
      return resolved;
    }

    return this.requestVolumeMove(sourceDisplaySetId, {
      orientationBefore: this.viewState.orientation,
    })
      ? resolved
      : this.viewState.orientation;
  }

  /**
   * Whether a display set can show an orientation. A display set on the
   * volume path shows every orientation that its data can render. A display
   * set that is drawn from its images shows the plane of its images, and any
   * other orientation when its images can move to the volume
   * (`canMoveToVolumePath`). A display set that is not mounted answers for a
   * mount with that orientation.
   */
  private canShowOrientation(
    displaySetId: string,
    orientation: PlanarViewState['orientation']
  ): boolean {
    const dataSet = this.getDescriptor(displaySetId);
    const mounted = this.mountedDisplaySets.get(displaySetId);

    if (!dataSet) {
      return false;
    }

    if (!mounted || !this.getBinding(displaySetId) || mounted.onVolumePath) {
      return defaultPlanarRenderPathDecisionService.canRender(dataSet, {
        orientation,
        volumeId: mounted?.options.volumeId,
        preferVolumePath: mounted?.onVolumePath,
      });
    }

    return (
      defaultPlanarRenderPathDecisionService.showsPlaneOfImages(
        dataSet,
        orientation
      ) ||
      defaultPlanarRenderPathDecisionService.canMoveToVolumePath(dataSet, {
        volumeId: mounted.requestedVolumeId,
      })
    );
  }

  private resolveStackInputImage(stackInput: IStackInput): IImage | undefined {
    const cachedImage = cache.getImage(stackInput.imageId);

    if (cachedImage) {
      return cachedImage;
    }

    if (!stackInput.imageData) {
      return;
    }

    return createPlanarImageFromVTKImageData(
      stackInput.imageId,
      stackInput.imageData as PlanarStackInputImageData
    );
  }

  private resolveOverlayReference(
    stackInput: IStackInput,
    image: IImage
  ): ViewportDataReference {
    const reference = stackInput.reference;

    if (reference && typeof reference.kind === 'string') {
      return reference;
    }

    return {
      kind: 'image',
      imageId: image.imageId,
    };
  }

  private resolveOverlayDisplaySetId(
    stackInput: IStackInput,
    image: IImage,
    reference: ViewportDataReference
  ): string {
    const explicitDisplaySetId = stackInput.displaySetId;

    if (typeof explicitDisplaySetId === 'string') {
      return explicitDisplaySetId;
    }

    if (
      reference.kind === 'segmentation' &&
      typeof reference.representationUID === 'string'
    ) {
      return reference.representationUID;
    }

    const baseDisplaySetId = image.imageId;

    if (!this.mountedData.hasBinding(baseDisplaySetId)) {
      return baseDisplaySetId;
    }

    return `overlay:${baseDisplaySetId}`;
  }

  protected findBindingDisplaySetIdByActorEntryUID(
    actorEntryUID: string
  ): string | undefined {
    return this.mountedData.findBindingDisplaySetIdByActorEntryUID(
      actorEntryUID
    );
  }

  /**
   * The id of the mounted display set whose data is the volume of this id,
   * as an event names it. A display set drawn from its images is found by
   * the id that its images have as a volume (of its registration, else the
   * default id of its images), whether the cache holds that volume or not,
   * and by the volume that `getVolumeIds()` names for it: the `volumeId` of
   * its mount while the cache holds that volume. So `getImageData(volumeId)`
   * and `getVOILUTState(volumeId)` answer for every id of `getVolumeIds()`.
   * When two mounted display sets share the volume: the source when it is
   * one of them, else the first in mount order, the order in which
   * `getVolumeIds()` meets them. Undefined for a volume that no display set
   * has.
   *
   * @param volumeId - The volume id.
   * @returns The display set id, or undefined.
   */
  public getDisplaySetIdForVolumeId(volumeId: string): string | undefined {
    return this.mountedData.findDisplaySetIdByVolumeId(volumeId);
  }

  protected getCurrentPlanarRendering(): PlanarRendering | undefined {
    return this.getCurrentBinding()?.rendering as PlanarRendering | undefined;
  }

  private resolveViewState(
    viewState: PlanarViewState,
    args: {
      frameOfReferenceUID?: string;
      sliceIndex?: number;
    } = {}
  ) {
    const data = this.getPlanarData();
    const rendering = this.getCurrentPlanarRendering();
    return resolvePlanarViewportView({
      viewState,
      data,
      frameOfReferenceUID:
        args.frameOfReferenceUID ?? this.resolveFrameOfReferenceUID(),
      renderContext: this.renderContext,
      rendering,
      canvasDimensions: rendering
        ? this.getCachedPlanarCanvasDimensions()
        : undefined,
      sliceIndex: args.sliceIndex,
    });
  }

  /**
   * Resolves the current viewport state through the Planar projection adapter
   * without exposing projection construction as part of the viewport API.
   */
  private getProjectionSnapshot(): PlanarProjectionSnapshot {
    const { height: canvasHeight, width: canvasWidth } =
      this.getCurrentCanvasDimensions();
    const snapshot = getPlanarProjectionSnapshot({
      viewport: this,
      canvasHeight,
      canvasWidth,
      frameOfReferenceUID: this.resolveFrameOfReferenceUID(),
      resolvedView: this.getResolvedView(),
      resolveViewState: (viewState) => this.resolveViewState(viewState),
      viewState: this.viewState,
    });

    if (!snapshot) {
      throw new Error('[PlanarViewport] Unable to resolve projection snapshot');
    }

    return snapshot;
  }

  /**
   * Returns the canvas CSS dimensions, reading clientWidth/clientHeight at most
   * once per resize() rather than on every call. clientWidth/clientHeight force
   * a synchronous layout reflow when layout is dirty; the annotation rendering
   * loop (worldToCanvas per contour point, interleaved with SVG writes) would
   * otherwise thrash layout. Canvas CSS size only changes on resize(), which
   * invalidates this cache. While the element has no size they are the last
   * size that the canvas had (`getFramingCanvasSize`), which is not cached,
   * so the size of the element is read again once it has one.
   */
  private getCachedPlanarCanvasDimensions(): {
    canvasHeight: number;
    canvasWidth: number;
  } {
    const cached = this.cachedCanvasDimensions;
    if (cached) {
      return cached;
    }

    const measured = this.keepCanvasSize();
    const { width, height } = measured ?? this.getFramingCanvasSize();
    const dimensions = { canvasHeight: height, canvasWidth: width };

    // Don't cache a transient 0x0 read (canvas not laid out yet); recompute
    // until the element has real dimensions so a stale zero never sticks.
    if (measured) {
      this.cachedCanvasDimensions = dimensions;
    }

    return dimensions;
  }

  /**
   * The CSS size of the canvas that shows the view: the CPU canvas while the
   * CPU draws, else the canvas of vtk.js. 0 by 0 while the element has no
   * size.
   */
  protected override measureCanvasSize(): { width: number; height: number } {
    const rendering = this.getCurrentPlanarRendering();
    const { clientWidth, clientHeight } = this.element;

    if (!clientWidth || !clientHeight || !rendering) {
      return { width: clientWidth, height: clientHeight };
    }

    const { canvasWidth, canvasHeight } = getPlanarViewStateCanvasDimensions({
      renderContext: this.renderContext,
      rendering,
    });

    return { width: canvasWidth, height: canvasHeight };
  }

  /**
   * The resolved view of the view state, kept until the view state, the
   * source, its data or rendering, the canvas size or the revision changes.
   * A render path bumps the revision (`invalidateResolvedView`) when it draws
   * another image or slice, so the frame of reference of the drawn image,
   * which comes from its metadata, is read when the view is resolved and not
   * on each lookup: a coordinate transform, which a tool makes for each point
   * that it draws, reads no metadata.
   */
  private resolveCachedViewState(
    viewState: PlanarViewState,
    args: {
      frameOfReferenceUID?: string;
      sliceIndex?: number;
    } = {}
  ) {
    if (args.frameOfReferenceUID || typeof args.sliceIndex === 'number') {
      return this.resolveViewState(viewState, args);
    }

    const data = this.getPlanarData();
    const rendering = this.getCurrentPlanarRendering();
    const sourceDisplaySetId = this.mountedData.getSourceDisplaySetId();
    const cache = this.resolvedViewCache;

    if (!rendering) {
      return this.resolveViewState(viewState, args);
    }

    const { canvasHeight, canvasWidth } =
      this.getCachedPlanarCanvasDimensions();

    if (
      cache &&
      cache.sourceDisplaySetId === sourceDisplaySetId &&
      cache.viewState === viewState &&
      cache.data === data &&
      cache.rendering === rendering &&
      cache.canvasHeight === canvasHeight &&
      cache.canvasWidth === canvasWidth &&
      cache.revision === this.resolvedViewCacheRevision
    ) {
      return cache.resolvedView;
    }

    const resolvedView = resolvePlanarViewportView({
      viewState,
      data,
      frameOfReferenceUID: this.resolveFrameOfReferenceUID(),
      renderContext: this.renderContext,
      rendering,
      canvasDimensions: {
        canvasHeight,
        canvasWidth,
      },
    });

    if (resolvedView) {
      this.resolvedViewCache = {
        sourceDisplaySetId,
        canvasHeight,
        canvasWidth,
        data,
        rendering,
        resolvedView,
        revision: this.resolvedViewCacheRevision,
        viewState,
      };
    }

    return resolvedView;
  }

  private clearResolvedViewCache(): void {
    this.resolvedViewCache = undefined;
    this.resolvedViewCacheRevision += 1;
  }

  private resolveFrameOfReferenceUID(): string {
    return this.viewReferences.resolveFrameOfReferenceUID();
  }

  private getFallbackPan(viewState = this.viewState): Point2 {
    const anchorCanvas = viewState.anchorCanvas ?? [0.5, 0.5];
    const anchorWorld = viewState.anchorWorld ?? [0, 0, 0];
    const { height, width } = this.getCurrentCanvasDimensions();
    const [scaleX, scaleY] = normalizePlanarScale(viewState.scale);

    return [
      (0 - anchorWorld[0]) * scaleX + (anchorCanvas[0] - 0.5) * width,
      (0 - anchorWorld[1]) * scaleY + (anchorCanvas[1] - 0.5) * height,
    ];
  }

  private getFallbackViewStateWithPan(
    viewState: PlanarViewState,
    nextPan: Point2
  ): PlanarViewState {
    const currentPan = this.getFallbackPan(viewState);
    const [ax, ay] = viewState.anchorCanvas ?? [0.5, 0.5];
    const { height: canvasHeight, width: canvasWidth } =
      this.getCurrentCanvasDimensions();
    const deltaX = nextPan[0] - currentPan[0];
    const deltaY = nextPan[1] - currentPan[1];

    return this.normalizeViewState({
      ...viewState,
      anchorCanvas: [
        ax + deltaX / Math.max(canvasWidth, 1),
        ay + deltaY / Math.max(canvasHeight, 1),
      ],
      displayArea: undefined,
    });
  }

  private buildFallbackCanvasToWorld(canvasPos: Point2): Point3 {
    const anchorCanvas = this.viewState.anchorCanvas ?? [0.5, 0.5];
    const anchorWorld = this.viewState.anchorWorld ?? [0, 0, 0];
    const { height, width } = this.getCurrentCanvasDimensions();
    const [scaleX, scaleY] = normalizePlanarScale(this.viewState.scale);

    return [
      anchorWorld[0] + (canvasPos[0] - anchorCanvas[0] * width) / scaleX,
      anchorWorld[1] + (canvasPos[1] - anchorCanvas[1] * height) / scaleY,
      anchorWorld[2],
    ];
  }

  private buildFallbackWorldToCanvas(worldPos: Point3): Point2 {
    const anchorCanvas = this.viewState.anchorCanvas ?? [0.5, 0.5];
    const anchorWorld = this.viewState.anchorWorld ?? [0, 0, 0];
    const { height, width } = this.getCurrentCanvasDimensions();
    const [scaleX, scaleY] = normalizePlanarScale(this.viewState.scale);

    return [
      (worldPos[0] - anchorWorld[0]) * scaleX + anchorCanvas[0] * width,
      (worldPos[1] - anchorWorld[1]) * scaleY + anchorCanvas[1] * height,
    ];
  }

  /** @param resolve - gives the next view state, from the one of now. */
  private applyResolvedViewState(resolve: () => PlanarViewState): void {
    this.announceViewState(resolve);

    if (this.isDestroyed) {
      return;
    }

    const nextCamera = resolve();
    const previousCamera = this.getResolvedCameraForEvent();
    const previousOrientation = this.viewState.orientation;

    this.clearResolvedViewCache();
    this.viewState = this.normalizeViewState(nextCamera);
    this.modified(previousCamera);
    if (!deepEqual(previousOrientation, this.viewState.orientation)) {
      this.refreshVolumeRouting({ planeChanged: true });
    }
  }

  private getResolvedCameraForEvent(): ICamera | undefined {
    return this.getResolvedView()?.toICamera() as unknown as
      | ICamera
      | undefined;
  }

  private getCurrentFraming(): DerivedPlanarFraming | undefined {
    const resolvedView = this.getResolvedView();

    if (!resolvedView) {
      return;
    }

    return {
      flipHorizontal: resolvedView.state.viewState.flipHorizontal === true,
      flipVertical: resolvedView.state.viewState.flipVertical === true,
      pan: resolvedView.pan,
      rotation: resolvedView.rotation,
      scale: resolvedView.scale,
      zoom: resolvedView.zoom,
    };
  }

  private getCurrentCanvasDimensions(): { width: number; height: number } {
    const rendering = this.getCurrentPlanarRendering();

    if (rendering) {
      const { canvasHeight, canvasWidth } =
        this.getCachedPlanarCanvasDimensions();

      return {
        width: canvasWidth || this.element.clientWidth,
        height: canvasHeight || this.element.clientHeight,
      };
    }

    return {
      width: this.element.clientWidth,
      height: this.element.clientHeight,
    };
  }

  private getCurrentPlanarData(): LoadedData<PlanarPayload> | undefined {
    return this.getCurrentBinding()?.data as
      | LoadedData<PlanarPayload>
      | undefined;
  }

  protected getReferenceViewContexts(): ViewReferenceContext[] {
    return this.viewReferences.getReferenceViewContexts(
      super.getReferenceViewContexts()
    );
  }
}

type PlanarStackInputImageData = {
  getDimensions: () => ArrayLike<number>;
  getSpacing: () => ArrayLike<number>;
  getPointData: () => {
    getScalars: () => {
      getData: () => ArrayLike<number>;
      getNumberOfComponents?: () => number;
    };
  };
};

function cloneViewportOptions(
  options: PlanarViewportInputOptions = {}
): PlanarViewportInputOptions {
  return deepClone(options);
}

function getBaseReformatOrientation(
  orientation: PlanarOrientation
):
  | OrientationAxis.AXIAL
  | OrientationAxis.CORONAL
  | OrientationAxis.SAGITTAL
  | undefined {
  switch (orientation) {
    case OrientationAxis.AXIAL_REFORMAT:
      return OrientationAxis.AXIAL;
    case OrientationAxis.CORONAL_REFORMAT:
      return OrientationAxis.CORONAL;
    case OrientationAxis.SAGITTAL_REFORMAT:
      return OrientationAxis.SAGITTAL;
    default:
      return;
  }
}

/**
 * The view vectors of a reformat name for a series of images, as the legacy
 * volume viewport gives them: the axes of the acquisition matched to the base
 * axis of the name. REFORMAT takes the axis closest to `viewPlaneNormal`, or
 * to the acquisition without one. Undefined when the first image has no image
 * orientation.
 */
function getReformatVectorsOfImages(
  orientation: PlanarOrientation,
  imageIds: string[] | undefined,
  viewPlaneNormal?: Point3
): OrientationVectors | undefined {
  const imageOrientationPatient = imageIds?.[0]
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageIds[0])
        ?.imageOrientationPatient
    : undefined;

  if (!imageOrientationPatient || imageOrientationPatient.length !== 6) {
    return;
  }

  const axes = getOrientationAxes(imageOrientationPatient);
  const rowCosine = vec3.clone(axes.rowCosines);
  const columnCosine = vec3.clone(axes.columnCosines);
  const scanAxis = vec3.cross(vec3.create(), rowCosine, columnCosine);
  const cameraVectors = calculateCameraPosition(
    rowCosine,
    columnCosine,
    scanAxis,
    getBaseReformatOrientation(orientation) ??
      getOrientationFromScanAxisNormal(
        viewPlaneNormal ? vec3.clone(viewPlaneNormal as vec3) : scanAxis
      )
  );

  return {
    viewPlaneNormal: cameraVectors.viewPlaneNormal,
    viewUp: cameraVectors.viewUp,
  };
}

function isReformatOrientation(orientation: PlanarOrientation): boolean {
  return (
    orientation === OrientationAxis.REFORMAT ||
    orientation === OrientationAxis.AXIAL_REFORMAT ||
    orientation === OrientationAxis.CORONAL_REFORMAT ||
    orientation === OrientationAxis.SAGITTAL_REFORMAT
  );
}

function createPlanarImageFromVTKImageData(
  imageId: string,
  imageData: PlanarStackInputImageData
): IImage {
  const dimensions = imageData.getDimensions();
  const spacing = imageData.getSpacing();
  const columns = dimensions[0] ?? 1;
  const rows = dimensions[1] ?? 1;
  const columnPixelSpacing = spacing[0] ?? 1;
  const rowPixelSpacing = spacing[1] ?? 1;
  const scalars = imageData.getPointData().getScalars();
  const scalarData = scalars.getData() as ReturnType<IImage['getPixelData']>;
  const scalarRange = scalarData.length
    ? getMinMax(scalarData)
    : { min: 0, max: 1 };
  const { min, max } =
    Number.isFinite(scalarRange.min) && Number.isFinite(scalarRange.max)
      ? scalarRange
      : { min: 0, max: 1 };
  const windowWidth = Math.max(max - min, 1);
  const dataType = scalarData.constructor?.name || 'Uint8Array';

  return {
    imageId,
    minPixelValue: min,
    maxPixelValue: max,
    slope: 1,
    intercept: 0,
    windowCenter: min + windowWidth / 2,
    windowWidth,
    voiLUTFunction: VOILUTFunctionType.LINEAR,
    getPixelData: () => scalarData,
    getCanvas: () => {
      const canvas = document.createElement('canvas');

      canvas.width = columns;
      canvas.height = rows;

      return canvas;
    },
    rows,
    columns,
    height: rows,
    width: columns,
    color: false,
    rgba: false,
    numberOfComponents: scalars.getNumberOfComponents?.() ?? 1,
    columnPixelSpacing,
    rowPixelSpacing,
    invert: false,
    photometricInterpretation: 'MONOCHROME2',
    sizeInBytes:
      (scalarData as { byteLength?: number }).byteLength ??
      scalarData.length * 4,
    dataType: dataType as IImage['dataType'],
  };
}

function isPlanarDisplaySetDescriptor(
  value: unknown
): value is PlanarDisplaySetDescriptor {
  if (!isImageDisplaySet(value) || value.imageIds.length === 0) {
    return false;
  }

  return value.volumeId === undefined || typeof value.volumeId === 'string';
}

/**
 * The index of the image that the `initialViewReference` of a source names,
 * when it is one of the images of the display set, so the first image that a
 * stack loads is that image, as `setViewReference` shows it.
 */
function getImageIdIndexOfInitialViewReference(
  imageIds: string[],
  options: PlanarMountOptions
): number | undefined {
  const referencedImageId = options.initialViewReference?.referencedImageId;

  if (options.role !== 'source' || !referencedImageId) {
    return;
  }

  const index = imageIds.indexOf(referencedImageId);

  return index >= 0 ? index : undefined;
}

let warnedOfMountMode = false;

/**
 * Warns once on the page when a mount passes `mode`, an option of the 6.0
 * betas that 6.0 ignores: the application says what a pane shows and where,
 * and the library decides whether it draws the images or their volume.
 */
function warnOfMountMode(options: PlanarMountOptions): void {
  if (warnedOfMountMode || !options || !('mode' in options)) {
    return;
  }

  warnedOfMountMode = true;
  log.warn(
    '[PlanarViewport] A mount passes "mode", which 6.0 ignores: a planar viewport decides by itself whether it draws the images of a display set or their volume. Delete the option; to show another plane, name its orientation in the mount options or in the viewport options'
  );
}

/**
 * The options that a mount keeps: the options that it was given, without
 * the appearance (applied once, at the mount) and, on the volume path, with
 * the id of the volume that it shows in place of the `volumeId` that it was
 * given. A display set that is drawn from its images shows no volume, so
 * its options name none.
 */
function getMountedOptions(
  options: PlanarMountOptions,
  onVolumePath: boolean,
  volumeId: string | undefined
): PlanarMountedDisplaySet['options'] {
  const mounted: PlanarMountOptions = { ...options };

  delete mounted.appearance;
  delete mounted.segmentationOverlay;
  delete mounted.volumeId;

  if (onVolumePath && volumeId) {
    mounted.volumeId = volumeId;
  }

  return mounted;
}

/**
 * Whether a display set that is no source is drawn from its own volume, when
 * its images form one, whatever the path of the source: a display set
 * registered with its image ids, as the PT of a fusion. Its slice is cut on
 * its own voxel grid at the plane of the source image on display, so it is
 * placed by its position and not by its index in a list; a source drawn from
 * its images keeps that path. An overlay registered with its image
 * (`addImages`, as the labelmap image of a slice) is drawn as that image on
 * either path, and an image overlay in world coordinates too.
 */
function drawsFromOwnVolume(
  dataSet: PlanarDisplaySetDescriptor,
  role: PlanarMountOptions['role']
): boolean {
  return (
    role !== 'source' &&
    !dataSet.image &&
    !dataSet.imageData &&
    !dataSet.useWorldCoordinateImageData
  );
}

/**
 * The order in which `setDisplaySets` loads its entries: the source first,
 * then the others in their order.
 */
function getSourceFirstOrder(count: number, sourceIndex: number): number[] {
  const order = Array.from({ length: count }, (_, index) => index);

  return sourceIndex > 0
    ? [sourceIndex, ...order.filter((index) => index !== sourceIndex)]
    : order;
}

/**
 * The plane of an image by its image plane metadata, as the image data of
 * that image gives it: its position, its row, column and normal directions
 * and its spacing, the slice thickness across. Undefined without a position
 * or the directions.
 */
function getImagePlaneData(
  imageId: string
): Pick<CPUIImageData, 'direction' | 'origin' | 'spacing'> | undefined {
  const plane = metaData.get(MetadataModules.IMAGE_PLANE, imageId);
  const { imagePositionPatient, rowCosines, columnCosines } = plane ?? {};

  if (
    imagePositionPatient?.length !== 3 ||
    rowCosines?.length !== 3 ||
    columnCosines?.length !== 3
  ) {
    return;
  }

  const frame = getImageFrame(plane);
  const normal = vec3.cross(
    vec3.create(),
    frame.rowCosines,
    frame.columnCosines
  );

  return {
    origin: [...frame.origin] as Point3,
    direction: [...frame.rowCosines, ...frame.columnCosines, ...normal] as Mat3,
    spacing: [
      plane.columnPixelSpacing ?? 1,
      plane.rowPixelSpacing ?? 1,
      plane.sliceThickness ?? 1,
    ] as Point3,
  };
}

/**
 * A reference that names an image and no plane, with the plane of that
 * image, for a view across the images: an image lies in its own plane, so
 * such a view shows it only after a turn.
 */
function withPlaneOfImage(
  viewRef: ViewReference,
  contexts: ViewReferenceContext[]
): ViewReference {
  if (viewRef.viewPlaneNormal || viewRef.planeRestriction) {
    return viewRef;
  }

  const imageId =
    getReferencedImageIdOfContexts(viewRef, contexts) ??
    viewRef.referencedImageId;
  const plane = imageId
    ? metaData.get(MetadataModules.IMAGE_PLANE, imageId)
    : undefined;

  if (plane?.rowCosines?.length !== 3 || plane.columnCosines?.length !== 3) {
    return viewRef;
  }

  const { rowCosines, columnCosines } = getImageFrame(plane);

  return {
    ...viewRef,
    viewPlaneNormal: [
      ...vec3.cross(vec3.create(), rowCosines, columnCosines),
    ] as Point3,
  };
}

export default PlanarViewport;
