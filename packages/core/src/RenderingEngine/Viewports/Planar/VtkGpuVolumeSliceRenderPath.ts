import vtkPlaneFactory from '@kitware/vtk.js/Common/DataModel/Plane';
import type vtkPlane from '@kitware/vtk.js/Common/DataModel/Plane';
import type vtkImageResliceMapper from '@kitware/vtk.js/Rendering/Core/ImageResliceMapper';
import { buildPlanarActorEntry } from './buildPlanarActorEntry';
import uuidv4 from '../../../utilities/uuidv4';
import { Events, ViewportType } from '../../../enums';
import createVolumeSliceActor from '../../helpers/createVolumeSliceActor';
import {
  defaultVolumeStrategyProvider,
  selectFirstReadyStrategy,
} from '../../helpers/volumeRenderStrategy';
import type {
  SelectVolumeStrategy,
  VolumeStrategyProvider,
  VolumeStrategyProvisionReason,
} from '../../helpers/volumeRenderStrategy';
import * as lifecycle from '../../helpers/volumeStrategyLifecycle';
import type { VolumeStrategyHooks } from '../../helpers/volumeStrategyLifecycle';
import { PlanarRenderModeId } from './planarRenderModeIds';
import type { IImageData, Point2, Point3 } from '../../../types';
import type {
  DataAddOptions,
  LoadedData,
  RenderPathAttachment,
  RenderPathDefinition,
  RenderPath,
} from '../ViewportArchitectureTypes';
import type {
  PlanarViewState,
  PlanarDisplaySetAppearance,
  PlanarPayload,
  PlanarResolvedICamera,
  PlanarViewportRenderContext,
  PlanarVtkVolumeAdapterContext,
} from './PlanarViewportTypes';
import type { PlanarVtkGpuVolumeSliceRendering } from './planarRuntimeTypes';
import {
  canvasToWorldContextPool,
  worldToCanvasContextPool,
} from './planarAdapterCoordinateTransforms';
import { triggerPlanarVolumeNewImageOfPlacedSlice } from './planarImageEvents';
import {
  applyPlanarICameraToActor,
  applyPlanarICameraToRenderer,
  fitPlanarCameraClippingRange,
} from './planarRenderCamera';
import {
  getPlanarRenderPathActiveSourceICamera,
  resolvePlanarRenderPathProjection,
} from './planarRenderPathProjection';
import { applyPlanarVolumeAppearance } from './planarVolumeAppearance';
import {
  getPlanarVolumeDefaults,
  settlePlanarVolumeDefaultVOIRange,
  withPlanarVolumeDefaults,
} from './planarVolumeDefaultAppearance';
import {
  acquiredFrameActors,
  withAcquiredFrames,
} from './planarAcquiredFrames';
import {
  isSegmentationOverlayData,
  isVolumeLoading,
} from '../renderingFidelity';
import { gridWorldToIndex } from '../../../utilities/voxelGrid';
import { getConfiguration } from '../../../init';
import volumeTextureStore from '../../../cache/volumeTextureStore';
import {
  getPlanarDeliveryUpdate,
  getPlanarFrameDeliveryKey,
  getPlanarOverlayFrameState,
} from './planarOverlayFrames';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import { createPlanarLoadingUpdates } from './planarLoadingUpdates';
import { getOwnDimensionGroupNumber } from './planarDimensionGroup';

const SLICE_OVERLAY_DEPTH_EPSILON = 1e-4;

/**
 * Renders for a delivery of a volume that loads, by the rule of the sampled
 * slice paths (`getPlanarDeliveryUpdate`): at the next animation frame when a
 * frame of the plane changed, at the next tick of the shared clock of the
 * load updates when the plane has no key (a plane across the frames, a slab
 * such as a MIP over the whole volume, which reads every frame), and not at
 * all when the frames of the plane are as they were at the last render. The
 * texture keeps the delivered frames marked, and the next render uploads
 * them. An overlay that was hidden and is still hidden (its frames hold no
 * data of its plane yet) renders nothing.
 */
function renderLoadingDelivery(
  rendering: PlanarVtkGpuVolumeSliceRendering,
  hidOverlayFrames: boolean,
  deliveryKey: string | undefined,
  loadingUpdates: ReturnType<typeof createPlanarLoadingUpdates>,
  camera: Parameters<typeof getPlanarDeliveryUpdate>[1]
): void {
  if (hidOverlayFrames && rendering.hidesOverlayFrames) {
    return;
  }

  const update = getPlanarDeliveryUpdate(
    rendering.imageVolume,
    camera,
    resolveSlabThickness(rendering.appearance?.slabThickness),
    deliveryKey
  );

  if (update !== 'none') {
    loadingUpdates[update]();
  }
}

/**
 * Shows the slice of an overlay only while every frame that its plane reads
 * holds data of its own position (`getPlanarOverlayFrameState`; this path
 * samples the 3D texture and cannot read the nearest frame alone). A source
 * and a segmentation draw every frame, and their visibility is not touched.
 * The visibility of the appearance and an acquired frame that shows in place
 * of the slice still hide it.
 */
export function applyOverlayFrameVisibility(
  ctx: PlanarVtkVolumeAdapterContext,
  rendering: PlanarVtkGpuVolumeSliceRendering,
  displaySetId: string
): void {
  const hides =
    !rendering.isSegmentationOverlay &&
    ctx.viewport.isCurrentDisplaySetId?.(displaySetId) === false &&
    getPlanarOverlayFrameState(
      rendering.imageVolume,
      getPlanarRenderPathActiveSourceICamera(ctx),
      resolveSlabThickness(rendering.appearance?.slabThickness)
    ) !== 'ready';
  const changed = hides !== !!rendering.hidesOverlayFrames;

  rendering.hidesOverlayFrames = hides;

  if (!hides && !changed) {
    return;
  }

  rendering.actor.setVisibility(
    rendering.appearance?.visible !== false &&
      !rendering.showsAcquiredFrame &&
      !hides
  );
}

// Trailing delay before repainting a slab-projecting segmentation overlay
// after its volume was modified (brush edits fire many events per second).
const PROJECTING_OVERLAY_RENDER_DELAY_MS = 240;
/** @internal */
export class VtkGpuVolumeSliceRenderPath
  implements RenderPath<PlanarVtkVolumeAdapterContext>
{
  /**
   * The provider that builds the strategies of this render path, and the
   * function that chooses the strategy of one render.
   *
   * A new render type defines its own provider, and that is how a new render
   * type defines new texture sets. A render component that implements phases
   * supplies its own selection, and that is where "reduced for the first
   * render, full resolution for the lossless render" belongs.
   */
  private readonly hooks: VolumeStrategyHooks<PlanarVtkGpuVolumeSliceRendering>;

  constructor(
    provideStrategies: VolumeStrategyProvider = defaultVolumeStrategyProvider,
    selectStrategy: SelectVolumeStrategy = selectFirstReadyStrategy
  ) {
    this.hooks = { provideStrategies, selectStrategy };
  }

  async addData(
    ctx: PlanarVtkVolumeAdapterContext,
    data: LoadedData,
    options: DataAddOptions
  ): Promise<RenderPathAttachment<PlanarDisplaySetAppearance>> {
    const payload: PlanarPayload = data as unknown as LoadedData<PlanarPayload>;
    const imageVolume = payload.imageVolume;
    const isSegmentationOverlay = isSegmentationOverlayData(payload, options);

    if (!imageVolume) {
      throw new Error(
        '[PlanarViewport] Volume rendering requires a prepared image volume'
      );
    }

    const { actor } = await createVolumeSliceActor(
      { volumeId: payload.volumeId, ...this.hooks },
      ctx.viewportId
    );
    const mapper = actor.getMapper() as vtkImageResliceMapper;

    ctx.display.activateRenderMode(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
    ctx.vtk.renderer.addActor(actor);

    const defaults = getPlanarVolumeDefaults(
      imageVolume,
      isSegmentationOverlay
    );
    const rendering: PlanarVtkGpuVolumeSliceRendering = {
      renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      actorEntryUID: uuidv4(),
      actor,
      overlayOrder: getImageSliceOverlayOrder(ctx.vtk.renderer, actor),
      imageVolume,
      imageIds: payload.imageIds,
      acquisitionOrientation: payload.acquisitionOrientation,
      mapper,
      currentImageIdIndex: payload.initialImageIdIndex ?? 0,
      maxImageIdIndex: payload.imageIds.length - 1,
      defaultVOIRange: defaults.defaultVOIRange,
      defaultInvert: defaults.defaultInvert,
      defaultVOILUTFunction: defaults.defaultVOILUTFunction,
      appearance: undefined,
      isSegmentationOverlay,
      viewportId: ctx.viewportId,
      excludeFromFidelity: isSegmentationOverlay,
      fullGrid: imageVolume.voxelGrid,
      // A slice samples no ray, so it has no interactive sample reduction.
      sampleDistanceLod: 1,
    };
    rendering.refreshFidelity = () => lifecycle.refreshFidelity(rendering);

    this.provisionStrategies(rendering, 'initial');
    this.applyStrategy(rendering);

    let deferredProjectionRenderTimer: ReturnType<typeof setTimeout> | null =
      null;
    let deliveryKey: string | undefined;
    const getDeliveryKey = () =>
      getPlanarFrameDeliveryKey(
        rendering.imageVolume,
        getPlanarRenderPathActiveSourceICamera(ctx),
        resolveSlabThickness(rendering.appearance?.slabThickness)
      );
    const loadingUpdates = createPlanarLoadingUpdates(() => {
      deliveryKey = getDeliveryKey();
      ctx.display.requestRender();
    }, ctx.display.scheduleBeforeRender);
    const removeVolumeSubscriptions = lifecycle.subscribeToVolumeEvents(
      payload.volumeId,
      (eventType) => {
        if (eventType === Events.IMAGE_VOLUME_MODIFIED) {
          // Volume writers mark the modified slices on the shared streaming
          // texture themselves; the mapper only needs to know that its
          // buffers are stale.
          rendering.mapper.modified();
        }
        lifecycle.onVolumeData(rendering, eventType, this.hooks);

        const hidOverlayFrames = !!rendering.hidesOverlayFrames;

        applyOverlayFrameVisibility(ctx, rendering, data.id);

        const isProjectingOverlay =
          rendering.isSegmentationOverlay &&
          (rendering.appearance?.slabThickness ?? 0) > 0;

        if (
          !isProjectingOverlay &&
          eventType === Events.IMAGE_VOLUME_MODIFIED &&
          isVolumeLoading(rendering.imageVolume)
        ) {
          renderLoadingDelivery(
            rendering,
            hidOverlayFrames,
            deliveryKey,
            loadingUpdates,
            getPlanarRenderPathActiveSourceICamera(ctx)
          );
          return;
        }

        if (!isProjectingOverlay) {
          loadingUpdates.cancel();
          ctx.display.requestRender();
          return;
        }

        // A slab-projecting overlay (e.g. labelmap over a MIP) re-marches the
        // whole slab per fragment, which is far too expensive to repeat for
        // every brush-stroke event; repaint once the modification stream goes
        // quiet instead of live.
        if (deferredProjectionRenderTimer !== null) {
          clearTimeout(deferredProjectionRenderTimer);
        }
        deferredProjectionRenderTimer = setTimeout(() => {
          deferredProjectionRenderTimer = null;
          ctx.display.requestRender();
        }, PROJECTING_OVERLAY_RENDER_DELAY_MS);
      }
    );
    rendering.removeStreamingSubscriptions = () => {
      loadingUpdates.cancel();

      if (deferredProjectionRenderTimer !== null) {
        clearTimeout(deferredProjectionRenderTimer);
        deferredProjectionRenderTimer = null;
      }
      removeVolumeSubscriptions();
    };
    imageVolume.load(() => {
      ctx.display.requestRender();
    });

    const attachment: RenderPathAttachment<PlanarDisplaySetAppearance> = {
      rendering,
      updateAppearance: (props) => {
        this.updateAppearance(ctx, rendering, props, data.id);
      },
      applyViewState: (camera) => {
        this.applyViewState(ctx, rendering, data.id, camera);
      },
      getFrameOfReferenceUID: () => {
        return this.getFrameOfReferenceUID(rendering);
      },
      getActorEntry: (data) => {
        const planarData = data as LoadedData<PlanarPayload>;

        return buildPlanarActorEntry(planarData, {
          actor: rendering.actor,
          uid: rendering.actorEntryUID,
          referencedIdFallback: planarData.volumeId,
        });
      },
      getImageData: () => {
        return this.getImageData(rendering);
      },
      render: () => {
        this.render(ctx, rendering);
      },
      resize: () => {
        this.resize(ctx, rendering, data.id);
      },
      removeData: () => {
        this.removeData(ctx, rendering);
      },
    };

    const mounted = isSegmentationOverlay
      ? attachment
      : withAcquiredFrames(ctx, data as LoadedData<PlanarPayload>, attachment);

    if (!defaults.settled) {
      const removeSubscriptions = rendering.removeStreamingSubscriptions;
      const stopDefaultVOIRange = settlePlanarVolumeDefaultVOIRange({
        ctx,
        displaySetId: data.id,
        volumeId: payload.volumeId,
        imageVolume,
        middleImageId: defaults.middleImageId,
        rendering,
        reapply: () => mounted.updateAppearance(rendering.appearance),
      });

      rendering.removeStreamingSubscriptions = () => {
        stopDefaultVOIRange();
        removeSubscriptions();
      };
    }

    return mounted;
  }

  private updateAppearance(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering: PlanarVtkGpuVolumeSliceRendering,
    props: unknown,
    displaySetId: string
  ): void {
    rendering.appearance = props as PlanarDisplaySetAppearance | undefined;
    // Segmentation overlays get their color/opacity transfer functions from
    // the segmentation styling (setLabelmapColorAndOpacity); rebuilding them
    // here from a VOI range would overwrite the label colors with a grayscale
    // ramp. Dropping the default VOI keeps the appearance application to
    // blend/slab/visibility for those actors.
    applyPlanarVolumeAppearance({
      actor: rendering.actor,
      defaultVOIRange: rendering.isSegmentationOverlay
        ? undefined
        : rendering.defaultVOIRange,
      mapper: rendering.mapper,
      props: withPlanarVolumeDefaults(rendering),
    });
    const activeSourceICamera = getPlanarRenderPathActiveSourceICamera(ctx);

    updateVolumeSlicePlane(rendering.mapper, activeSourceICamera);
    applyPlanarICameraToActor({
      actor: rendering.actor,
      activeSourceICamera,
    });
    rendering.overlayOrder = getSliceActorDepthOrder(
      ctx,
      displaySetId,
      rendering.actor
    );
    updateVolumeSliceActorDepthOffset(
      rendering.actor,
      activeSourceICamera,
      rendering.overlayOrder
    );
    applyOverlayFrameVisibility(ctx, rendering, displaySetId);
    ctx.vtk.renderer.resetCameraClippingRange();
    fitPlanarCameraClippingRange(ctx.vtk.renderer);
  }

  private applyViewState(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering: PlanarVtkGpuVolumeSliceRendering,
    displaySetId: string,
    cameraInput: unknown
  ): void {
    const camera = cameraInput as PlanarViewState | undefined;

    ctx.display.activateRenderMode(PlanarRenderModeId.VTK_GPU_VOLUME_SLICE);
    this.applyDimensionGroup(rendering, camera);
    this.syncRenderCamera(ctx, rendering, displaySetId, camera, true);
  }

  /**
   * Binds the texture of the dimension group that the viewport shows: a
   * texture of the viewport for a dimension group of its own
   * (`provisionDimensionGroupStrategy`), else the texture of the volume,
   * which holds the dimension group of the volume.
   */
  private applyDimensionGroup(
    rendering: PlanarVtkGpuVolumeSliceRendering,
    viewState: PlanarViewState | undefined
  ): void {
    const dimensionGroupNumber = getOwnDimensionGroupNumber(
      viewState,
      rendering.imageVolume
    );

    if (dimensionGroupNumber === rendering.dimensionGroupNumber) {
      return;
    }

    rendering.dimensionGroupNumber = dimensionGroupNumber;
    this.provisionStrategies(rendering, 'dimensionGroup');
    this.applyStrategy(rendering);
  }

  private syncRenderCamera(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering: PlanarVtkGpuVolumeSliceRendering,
    displaySetId: string,
    camera: PlanarViewState | undefined,
    triggerImageEvent: boolean
  ): void {
    const projection = resolvePlanarRenderPathProjection({
      ctx,
      displaySetId,
      rendering,
      viewState: camera,
    });

    if (!projection) {
      return;
    }

    if (projection.isSourceBinding) {
      applyPlanarICameraToRenderer({
        renderer: ctx.vtk.renderer,
        activeSourceICamera: projection.resolvedICamera,
      });
    }

    applyPlanarICameraToActor({
      actor: rendering.actor,
      activeSourceICamera: projection.activeSourceICamera,
    });
    const imageIdIndexChanged =
      projection.currentImageIdIndex !== rendering.currentImageIdIndex;
    const maxImageIdIndexChanged =
      projection.maxImageIdIndex !== rendering.maxImageIdIndex;

    rendering.currentImageIdIndex = projection.currentImageIdIndex;
    rendering.maxImageIdIndex = projection.maxImageIdIndex;

    if (imageIdIndexChanged || maxImageIdIndexChanged) {
      ctx.viewport.invalidateResolvedView();
    }

    updateVolumeSlicePlane(rendering.mapper, projection.activeSourceICamera);
    rendering.overlayOrder = getSliceActorDepthOrder(
      ctx,
      displaySetId,
      rendering.actor
    );
    updateVolumeSliceActorDepthOffset(
      rendering.actor,
      projection.activeSourceICamera,
      rendering.overlayOrder
    );
    applyOverlayFrameVisibility(ctx, rendering, displaySetId);
    ctx.vtk.renderer.resetCameraClippingRange();
    fitPlanarCameraClippingRange(ctx.vtk.renderer);

    if (triggerImageEvent) {
      triggerPlanarVolumeNewImageOfPlacedSlice(ctx, {
        displaySetId,
        rendering,
        viewState: camera,
        isSourceBinding: projection.isSourceBinding,
        imageIdIndexChanged,
      });
    }
  }

  private canvasToWorld(
    ctx: PlanarVtkVolumeAdapterContext,
    canvasPos: Point2
  ): Point3 {
    return canvasToWorldContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      canvasPos,
    });
  }

  private worldToCanvas(
    ctx: PlanarVtkVolumeAdapterContext,
    worldPos: Point3
  ): Point2 {
    return worldToCanvasContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      worldPos,
    });
  }

  private getFrameOfReferenceUID(
    rendering: PlanarVtkGpuVolumeSliceRendering
  ): string | undefined {
    return rendering.imageVolume.metadata?.FrameOfReferenceUID;
  }

  private getImageData(
    rendering: PlanarVtkGpuVolumeSliceRendering
  ): IImageData | undefined {
    return buildPlanarVolumeImageData(rendering.imageVolume);
  }

  private render(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering?: PlanarVtkGpuVolumeSliceRendering
  ): void {
    if (rendering) {
      this.applyStrategy(rendering);
      this.setFillHint(ctx, rendering);
    }

    ctx.display.requestRender();
  }

  /**
   * Starts the next budgeted fill of the bound texture at the slice of the
   * focal point, so the slice that this view shows fills first.
   */
  private setFillHint(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering: PlanarVtkGpuVolumeSliceRendering
  ): void {
    const focalPoint = getPlanarRenderPathActiveSourceICamera(ctx)?.focalPoint;
    const grid = rendering.boundGrid?.grid;

    if (focalPoint && grid) {
      rendering.boundTexture?.setFillHint?.(
        gridWorldToIndex(grid, focalPoint)[2]
      );
    }
  }

  private resize(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering: PlanarVtkGpuVolumeSliceRendering,
    displaySetId: string
  ): void {
    const camera = ctx.viewport.getViewState();

    this.syncRenderCamera(ctx, rendering, displaySetId, camera, false);
    ctx.display.requestRender();
  }

  /**
   * Removes the actor and gives back the texture set that it drew. While slice
   * first is on (the global `rendering.planar.sliceFirst`), the texture sets
   * of the volume that no consumer holds any more are evicted as well: a
   * display set that leaves this path for the sampled slice path needs no 3D
   * texture, and a device that is short of GPU memory gets it back at once.
   * A set that another viewport, render path or legacy actor still holds
   * stays. With slice first off the store keeps its sets for a later mount.
   */
  private removeData(
    ctx: PlanarVtkVolumeAdapterContext,
    rendering: PlanarVtkGpuVolumeSliceRendering
  ): void {
    lifecycle.releaseStrategies(rendering);
    rendering.removeStreamingSubscriptions?.();
    ctx.vtk.renderer.removeActor(rendering.actor);

    if (getConfiguration().rendering?.planar?.sliceFirst !== false) {
      volumeTextureStore.evictUnheldSetsOfVolume(
        rendering.imageVolume.volumeId
      );
    }
  }

  private provisionStrategies(
    rendering: PlanarVtkGpuVolumeSliceRendering,
    reason: VolumeStrategyProvisionReason
  ): void {
    lifecycle.provisionStrategies(
      rendering,
      this.hooks.provideStrategies,
      reason
    );
  }

  private applyStrategy(rendering: PlanarVtkGpuVolumeSliceRendering): void {
    lifecycle.applyStrategy(rendering, this.hooks);
  }
}

/** @internal */
export class VtkGpuVolumeSlicePath
  implements
    RenderPathDefinition<
      PlanarViewportRenderContext,
      PlanarVtkVolumeAdapterContext
    >
{
  readonly id = 'planar:vtk-gpu-volume-slice';
  readonly type = ViewportType.PLANAR;

  matches(data: LoadedData, options: DataAddOptions): boolean {
    return (
      data.type === 'image' &&
      options.renderMode === PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
  }

  createRenderPath() {
    return new VtkGpuVolumeSliceRenderPath();
  }

  selectContext(
    rootContext: PlanarViewportRenderContext
  ): PlanarVtkVolumeAdapterContext {
    return {
      viewportId: rootContext.viewportId,
      renderingEngineId: rootContext.renderingEngineId,
      type: rootContext.type,
      viewport: rootContext.viewport,
      renderPath: rootContext.renderPath,
      view: rootContext.view,
      display: rootContext.display,
      vtk: rootContext.vtk,
    };
  }
}

function ensureSlicePlane(mapper: vtkImageResliceMapper): vtkPlane {
  const existingSlicePlane = mapper.getSlicePlane?.();

  if (existingSlicePlane) {
    return existingSlicePlane;
  }

  const slicePlane = vtkPlaneFactory.newInstance();
  mapper.setSlicePlane(slicePlane);

  return slicePlane;
}

function updateVolumeSlicePlane(
  mapper: vtkImageResliceMapper,
  activeSourceICamera?: Pick<
    PlanarResolvedICamera,
    'focalPoint' | 'viewPlaneNormal'
  >
): void {
  if (
    !activeSourceICamera?.focalPoint ||
    !activeSourceICamera.viewPlaneNormal
  ) {
    return;
  }

  const slicePlane = ensureSlicePlane(mapper);
  slicePlane.setOrigin(...activeSourceICamera.focalPoint);
  slicePlane.setNormal(...activeSourceICamera.viewPlaneNormal);
}

/** @internal The depth order of a slice actor; acquired frame actors do not count. */
export function getImageSliceOverlayOrder(
  renderer: PlanarVtkVolumeAdapterContext['vtk']['renderer'],
  actor: PlanarVtkGpuVolumeSliceRendering['actor']
): number {
  const imageSliceActors = renderer
    .getActors()
    .filter(
      (currentActor) =>
        currentActor?.getClassName?.() === 'vtkImageSlice' &&
        !acquiredFrameActors.has(currentActor)
    );

  return Math.max(0, imageSliceActors.indexOf(actor));
}

/**
 * @internal The depth order of a slice actor at a camera sync. The source is
 * 0. An overlay is 1 plus its place among the slice actors of the overlays,
 * in the order of the renderer, so it lies in front of the source whatever
 * the place of the source actor. A remount in place puts the new actor in the
 * place of the old one in the renderer, and a labelmap or another actor may be
 * added at any time, so the order is read again at each sync and never kept
 * from `addData`. An actor that is not yet an overlay of the
 * viewport takes its place among all slice actors, at least 1.
 */
export function getSliceActorDepthOrder(
  ctx: Pick<PlanarVtkVolumeAdapterContext, 'viewport' | 'vtk'>,
  displaySetId: string,
  actor: PlanarVtkGpuVolumeSliceRendering['actor']
): number {
  if (ctx.viewport.isCurrentDisplaySetId(displaySetId)) {
    return 0;
  }

  const overlayActors = new Set<unknown>(
    ctx.viewport.getOverlayActors().map((entry) => entry.actor)
  );
  const overlaySliceActors = ctx.vtk.renderer
    .getActors()
    .filter(
      (currentActor) =>
        currentActor?.getClassName?.() === 'vtkImageSlice' &&
        !acquiredFrameActors.has(currentActor) &&
        overlayActors.has(currentActor)
    );
  const index = overlaySliceActors.indexOf(actor);

  return index >= 0
    ? index + 1
    : Math.max(1, getImageSliceOverlayOrder(ctx.vtk.renderer, actor));
}

/**
 * @internal Moves a slice actor along the view normal by its overlay order.
 * `planeOffset` adds a move in world units, which a render path whose slice
 * does not lie on the view plane uses to bring it onto that plane.
 */
export function updateVolumeSliceActorDepthOffset(
  actor: PlanarVtkGpuVolumeSliceRendering['actor'],
  activeSourceICamera?: Pick<PlanarResolvedICamera, 'viewPlaneNormal'>,
  overlayOrder = 0,
  planeOffset = 0
): void {
  if (
    !activeSourceICamera?.viewPlaneNormal ||
    (overlayOrder <= 0 && planeOffset === 0)
  ) {
    actor.setPosition(0, 0, 0);
    return;
  }

  const [x, y, z] = activeSourceICamera.viewPlaneNormal;
  const offset =
    Math.max(0, overlayOrder) * SLICE_OVERLAY_DEPTH_EPSILON + planeOffset;

  // Keep later slice actors microscopically closer to the camera to avoid
  // depth-buffer ties between coplanar fusion overlays.
  actor.setPosition(x * offset, y * offset, z * offset);
}

/** @internal The image data of a volume, as a volume render path returns it. */
export function buildPlanarVolumeImageData(
  imageVolume
): IImageData | undefined {
  const vtkImageData = imageVolume.imageData;

  if (!vtkImageData) {
    return;
  }

  return {
    dimensions: vtkImageData.getDimensions(),
    spacing: vtkImageData.getSpacing(),
    origin: vtkImageData.getOrigin(),
    direction: vtkImageData.getDirection(),
    imageData: vtkImageData,
    metadata: {
      Modality: imageVolume.metadata?.Modality,
      FrameOfReferenceUID: imageVolume.metadata?.FrameOfReferenceUID,
    },
    get scalarData() {
      return imageVolume.voxelManager?.getScalarData();
    },
    scaling: imageVolume.scaling,
    hasPixelSpacing: imageVolume.hasPixelSpacing,
    voxelManager: imageVolume.voxelManager,
  };
}
