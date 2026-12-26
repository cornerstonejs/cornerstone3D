import { fidelityIssuesOfVolume } from '../../helpers/fidelityIndicator/fidelityIssues';
import { buildPlanarActorEntry } from './buildPlanarActorEntry';
import uuidv4 from '../../../utilities/uuidv4';
import { Events, InterpolationType, ViewportType } from '../../../enums';
import * as lifecycle from '../../helpers/volumeStrategyLifecycle';
import { PlanarRenderModeId } from './planarRenderModeIds';
import type { IImageData, IImageVolume } from '../../../types';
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
import type { PlanarVtkCpuSliceRendering } from './planarRuntimeTypes';
import { triggerPlanarVolumeNewImageOfPlacedSlice } from './planarImageEvents';
import {
  applyPlanarICameraToRenderer,
  fitPlanarCameraClippingRange,
} from './planarRenderCamera';
import {
  getPlanarRenderPathActiveSourceICamera,
  resolvePlanarRenderPathProjection,
} from './planarRenderPathProjection';
import {
  MAX_SCREEN_SLICE_SIZE,
  PlanarSliceSampler,
  getPlanarCpuSliceInputs,
  getVolumeClipPlanes,
} from './planarCpuSlice';
import type { PlanarCpuSlice, PlanarCpuSliceInputs } from './planarCpuSlice';
import { getShownVolume, getRenderVolume } from '../volumeDimensionGroup';
import {
  canSampleVolume,
  getCanvasScreenSliceGeometry,
  getNeighbourCameras,
  getRestDelay,
  recordPlaneMove,
  scheduleCpuSliceRestWork,
  watchEndOfLoad,
} from './planarCpuSliceRest';
import type { PlanarSlicePlaneMoves } from './planarCpuSliceRest';
import {
  PlanarCpuSliceActor,
  drawLayersWithoutSlice,
} from './planarCpuSliceActor';
import { buildPlanarVolumeImageData } from './VtkGpuVolumeSliceRenderPath';
import { getSliceActorDepthOrder } from './planarSliceDepth';
import {
  isSegmentationOverlayData,
  isShownDataLoading,
  isVolumeLoading,
} from '../renderingFidelity';
import { getRenderingCapabilities } from '../../../utilities/renderingCapabilities';
import { canFilterFloatTextures } from '../../vtkClasses/floatLinearFilter';
import {
  getPlanarDeliveryUpdate,
  getPlanarFrameDeliveryKey,
  getPlanarOverlayFrameState,
} from './planarOverlayFrames';
import type { PlanarOverlayFrameState } from './planarOverlayFrames';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import { createPlanarLoadingUpdates } from './planarLoadingUpdates';
import { inBackgroundTask } from '../../../utilities/whenIdle';
import {
  getPlanarVolumeDefaults,
  watchPlanarVolumeDefaults,
  getPlanarDefaultVOIRange,
  withPlanarVolumeDefaults,
} from './planarVolumeDefaultAppearance';

/**
 * The layers of each pane (by its vtk.js renderer) whose build before the
 * first slice waits for its task (`scheduleBuildBeforeFirstSlice`).
 */
const layersToBuild = new WeakMap<object, Set<PlanarCpuSliceActor>>();

/** The parts of one mounted sampled slice. */
type CpuSliceMount = PlanarSlicePlaneMoves & {
  ctx: PlanarVtkVolumeAdapterContext;
  displaySetId: string;
  rendering: PlanarVtkCpuSliceRendering;
  sampler: PlanarSliceSampler;
  draw: PlanarCpuSliceActor;
  /** The largest width or height of a slice (`getCpuSliceMaxSize`). */
  maxSliceSize: number;
  /** Cancels the pending work at rest: the rest timer or an idle prefetch. */
  cancelRestWork?: () => void;
  /** Cancels the build before the first slice (`scheduleBuildBeforeFirstSlice`). */
  cancelBuildBeforeFirstSlice?: () => void;
  /** What the layer may draw of the plane of the last update. */
  overlayFrames?: PlanarOverlayFrameState;
  /**
   * The key of the deliveries of the frames of the plane of the last update
   * (`getPlanarFrameDeliveryKey`), when one is kept.
   */
  deliveryKey?: string;
  /**
   * True while the layer drew nothing at the fit of the clipping range of
   * the camera (a mount or a move before any frame of its plane arrived), so
   * that its first slice fits it (`fitClippingRangeToSlice`).
   */
  fitWhenDrawn?: boolean;
};

/**
 * The render path of `vtkCpuSlice`: a volume-backed display set whose
 * visible slice is cut out of the volume on the CPU and drawn as a 2D image.
 * No 3D texture is made for it.
 *
 * It wires two steps: the sample step (`PlanarSliceSampler`, plain data) and
 * the draw step (`PlanarCpuSliceActor`, the only part that knows vtk.js
 * image classes). Navigation, events, appearance and depth order follow
 * `VtkGpuVolumeSliceRenderPath`.
 *
 * It draws one value per voxel, so it refuses a volume of several components
 * per voxel (a colour volume), which the render path decision never sends
 * here.
 *
 * It has no acquired frames (`withAcquiredFrames`): the volume path shows them
 * in place of a reduced texture, and this path samples the full-resolution
 * voxels, so every plane, the acquisition plane too, is already exact.
 *
 * @internal
 */
export class VtkCpuSliceRenderPath
  implements RenderPath<PlanarVtkVolumeAdapterContext>
{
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

    if ((imageVolume.voxelManager?.numberOfComponents ?? 1) > 1) {
      throw new Error(
        '[PlanarViewport] vtkCpuSlice draws one value per voxel; a volume of several components per voxel needs another render mode'
      );
    }

    const defaults = getPlanarVolumeDefaults(
      imageVolume,
      isSegmentationOverlay
    );
    const draw = new PlanarCpuSliceActor({
      voxelManager: imageVolume.voxelManager,
      viewportId: ctx.viewportId,
    });

    if (isSegmentationOverlay) {
      draw.mapper.set({ isSegmentationOverlay: true }, true);
    }
    draw.setClipPlanes(getVolumeClipPlanes(imageVolume));
    ctx.display.activateRenderMode(PlanarRenderModeId.VTK_CPU_SLICE);
    ctx.vtk.renderer.addActor(draw.actor);

    const maxSliceSize = getCpuSliceMaxSize();
    const sampler = new PlanarSliceSampler({
      keepFractions: canFilterFloatTextures(),
      maxSliceSize,
      canFilterFloatTextures: () => canFilterFloatTextures(),
      sampleSlabsInSteps: true,
      onlyArrivedFrames: true,
    });
    const rendering: PlanarVtkCpuSliceRendering = {
      renderMode: PlanarRenderModeId.VTK_CPU_SLICE,
      actorEntryUID: uuidv4(),
      actor: draw.actor,
      mapper: draw.mapper,
      overlayOrder: getSliceActorDepthOrder(ctx, data.id, draw.actor),
      imageVolume,
      imageIds: payload.imageIds,
      acquisitionOrientation: payload.acquisitionOrientation,
      currentImageIdIndex: payload.initialImageIdIndex ?? 0,
      maxImageIdIndex: payload.imageIds.length - 1,
      defaultVOIRange: defaults.defaultVOIRange,
      defaultWindowRange: defaults.defaultWindowRange,
      defaultInvert: defaults.defaultInvert,
      defaultVOILUTFunction: defaults.defaultVOILUTFunction,
      defaultVOILUT: defaults.defaultVOILUT,
      appearance: undefined,
      isSegmentationOverlay,
      excludeFromFidelity: isSegmentationOverlay,
      fullGrid: imageVolume.voxelGrid,
      sampleDistanceLod: 1,
      getSliceCacheStatistics: () => sampler.getStatistics(),
    };
    const mount: CpuSliceMount = {
      ctx,
      displaySetId: data.id,
      rendering,
      sampler,
      draw,
      maxSliceSize,
    };

    rendering.refreshFidelity = () =>
      refreshCpuSliceFidelity(
        rendering,
        sampler,
        getCpuSliceShownVolume(mount)
      );
    rendering.refreshFidelity();

    const removeVolumeSubscriptions = this.subscribeToVolumeData(
      mount,
      payload.volumeId
    );
    const stopDefaultVOIRange =
      defaults.settled && !defaults.loading
        ? undefined
        : watchPlanarVolumeDefaults({
            ctx,
            displaySetId: data.id,
            volumeId: payload.volumeId,
            imageVolume,
            defaults,
            rendering,
            reapply: () => this.updateAppearance(mount, rendering.appearance),
          });

    rendering.removeStreamingSubscriptions = () => {
      stopDefaultVOIRange?.();
      removeVolumeSubscriptions();
    };
    mount.cancelBuildBeforeFirstSlice =
      this.scheduleBuildBeforeFirstSlice(mount);

    return {
      rendering,
      updateAppearance: (props) => {
        this.updateAppearance(mount, props);
      },
      applyViewState: (camera) => {
        this.applyViewState(mount, camera);
      },
      getFrameOfReferenceUID: () => {
        return rendering.imageVolume.metadata?.FrameOfReferenceUID;
      },
      getActorEntry: (data) => {
        const planarData = data as LoadedData<PlanarPayload>;

        return buildPlanarActorEntry(planarData, {
          actor: rendering.actor,
          uid: rendering.actorEntryUID,
          referencedIdFallback: planarData.volumeId,
        });
      },
      getImageData: (): IImageData | undefined => {
        return buildPlanarVolumeImageData(
          getShownVolume(rendering.imageVolume, ctx.viewport.getViewState())
        );
      },
      render: () => {
        ctx.display.requestRender();
      },
      resize: () => {
        this.syncRenderCamera(mount, ctx.viewport.getViewState(), false);
        ctx.display.requestRender();
      },
      removeData: () => {
        this.removeData(mount);
      },
    };
  }

  /**
   * Listens for new voxel data of the volume and for a change of its active
   * dimension group, and samples the visible slice again for each. A delivery of
   * a load changes frames only (`PlanarSliceSampler.invalidateFrames`): the
   * acquisition plane takes its frame again, and a plane across the frames
   * gathers again the rows of the frames that arrived and uploads only those;
   * the end of the load samples the slice whole once more. While the
   * volume loads, a plane whose frames have no key samples at the ticks of
   * the shared clock of the load updates (`createPlanarLoadingUpdates`), at
   * most once per tick. Where the frames of the plane are few enough to keep their key
   * (`getPlanarFrameDeliveryKey`), a delivery that leaves them as they were
   * (a copy into a frame that the plane does not read) samples nothing, and
   * one that changes them samples at the next animation frame, so the own
   * frame of the plane shows as soon as it arrives; the kept slices of the
   * other planes are stale all the same, so a move to one samples it again. No
   * delivery puts off the work at rest of a view that nobody moves. Any other
   * change (an edit of the voxels, the end of the load, a new dimension group)
   * samples at the next animation frame. An update renders only when the
   * layer drew something before or draws something now (`updateSlice`): an
   * overlay whose frames still hold no data of its plane, and a layer none of
   * whose frames of its plane has arrived (the sampler samples only arrived
   * frames), stay as they were, and the pane draws no frame for them. A
   * change of the texture limits does
   * not concern this path, which holds no 3D texture. The load callback of
   * the volume can come after the listeners are removed; it then does
   * nothing. Once the volume has left the cache nothing samples any more: the
   * layer keeps its last slice until it goes or mounts another volume.
   *
   * @returns the function that removes the listeners
   */
  private subscribeToVolumeData(
    mount: CpuSliceMount,
    volumeId: string
  ): () => void {
    const { rendering, sampler } = mount;
    let onlyLoads = true;
    const updates = createPlanarLoadingUpdates(() => {
      const changed = this.updateSlice(
        mount,
        getPlanarRenderPathActiveSourceICamera(mount.ctx),
        onlyLoads
      );

      onlyLoads = true;

      if (changed) {
        mount.ctx.display.requestRender();
      }

      return mount.draw.getSlice() !== undefined;
    }, mount.ctx.display.scheduleBeforeRender);
    const updateWhole = () => {
      onlyLoads = false;
      sampler.invalidate();
      updates.now();
    };
    // volume.modified() and preview changes can both replace sampled pixels
    // without a delivery event. Keep the frame-level updates while streaming.
    const pixels = rendering.imageVolume.imageData?.onModified?.(() => {
      if (
        rendering.isSegmentationOverlay ||
        !isVolumeLoading(rendering.imageVolume)
      ) {
        updateWhole();
      }
    });
    const isEndOfLoad = watchEndOfLoad(rendering.imageVolume);
    const removeVolumeSubscriptions = lifecycle.subscribeToVolumeEvents(
      volumeId,
      (eventType) => {
        const endOfLoad = isEndOfLoad(eventType);

        if (
          eventType === Events.VOLUME_TEXTURE_LIMITS_CHANGED ||
          !canSampleVolume(rendering.imageVolume)
        ) {
          return;
        }

        if (endOfLoad) {
          sampler.invalidateAtEndOfLoad();
          updates.now();
          return;
        }

        if (
          eventType !== Events.IMAGE_VOLUME_MODIFIED ||
          !isVolumeLoading(rendering.imageVolume)
        ) {
          updateWhole();
          return;
        }

        const update = getPlanarDeliveryUpdate(
          getCpuSliceShownVolume(mount),
          getPlanarRenderPathActiveSourceICamera(mount.ctx),
          resolveSlabThickness(rendering.appearance?.slabThickness),
          mount.deliveryKey
        );

        if (update === 'none') {
          sampler.invalidateOtherPlanes();
          return;
        }

        sampler.invalidateFrames();
        updates[update]();
      }
    );
    let active = true;

    rendering.imageVolume.load(() => {
      if (active) {
        updates.soon();
      }
    });

    return () => {
      active = false;
      pixels?.unsubscribe();
      updates.cancel();
      removeVolumeSubscriptions();
    };
  }

  private updateAppearance(mount: CpuSliceMount, props: unknown): void {
    const { ctx, draw, rendering } = mount;

    rendering.appearance = props as PlanarDisplaySetAppearance | undefined;
    draw.applyAppearance(
      withPlanarVolumeDefaults(rendering),
      rendering.isSegmentationOverlay
        ? undefined
        : getPlanarDefaultVOIRange(rendering),
      rendering.isSegmentationOverlay ? undefined : InterpolationType.LINEAR
    );
    this.updateSlice(mount, getPlanarRenderPathActiveSourceICamera(ctx));
    ctx.vtk.renderer.resetCameraClippingRange();
    fitPlanarCameraClippingRange(ctx.vtk.renderer);
  }

  private applyViewState(mount: CpuSliceMount, cameraInput: unknown): void {
    mount.ctx.display.activateRenderMode(PlanarRenderModeId.VTK_CPU_SLICE);
    this.syncRenderCamera(
      mount,
      cameraInput as PlanarViewState | undefined,
      true
    );
  }

  private syncRenderCamera(
    mount: CpuSliceMount,
    camera: PlanarViewState | undefined,
    triggerImageEvent: boolean
  ): void {
    const { ctx, displaySetId, rendering } = mount;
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

    const imageIdIndexChanged =
      projection.currentImageIdIndex !== rendering.currentImageIdIndex;
    const maxImageIdIndexChanged =
      projection.maxImageIdIndex !== rendering.maxImageIdIndex;

    rendering.currentImageIdIndex = projection.currentImageIdIndex;
    rendering.maxImageIdIndex = projection.maxImageIdIndex;

    if (imageIdIndexChanged || maxImageIdIndexChanged) {
      ctx.viewport.invalidateResolvedView();
    }

    this.updateSlice(mount, projection.activeSourceICamera);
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

  /**
   * Samples the slice of the camera plane, when the plane or the sampling
   * inputs changed, with pixels of about the voxel size so that a move stays
   * fast, and places the actor for the camera. The kept slice of the screen
   * grid is drawn instead when the screen grid did not move (a change of the
   * appearance). Each call is a change of the view: it cancels the work at
   * rest and starts the rest timer again. Only the frames of a load and its
   * end (`onlyLoads`) leave the view as it is: its rest goes on counting, and
   * the slice of the screen grid of a view at rest is sampled again at once.
   *
   * @returns false when the layer draws nothing now and drew nothing before
   * (an overlay whose frames still hold no data of its plane, a plane none of
   * whose frames has arrived), or when its volume left the cache: its picture
   * did not change, and an update of the load renders nothing for it.
   */
  private updateSlice(
    mount: CpuSliceMount,
    camera: PlanarResolvedICamera | undefined,
    onlyLoads = false
  ): boolean {
    const { draw, sampler } = mount;
    const drewSomething = draw.getSlice() !== undefined;

    cancelRestWork(mount);

    if (!canSampleVolume(mount.rendering.imageVolume)) {
      return false;
    }

    if (!onlyLoads) {
      mount.changedAt = performance.now();
    }

    recordPlaneMove(mount, camera);
    mount.overlayFrames = getCpuSliceOverlayFrames(mount, camera);
    mount.deliveryKey = getCpuSliceDeliveryKey(mount, camera);

    if (mount.overlayFrames === 'empty') {
      this.drawSlice(mount, camera, undefined);
      reportSamplingState(mount);
      return drewSomething;
    }

    const slice = sampler.sample(
      getCpuSliceVolume(mount),
      camera,
      getCpuSliceMountInputs(mount),
      getCanvasScreenSliceGeometry(
        mount.ctx.vtk.rasterSize ?? mount.ctx.vtk.canvas,
        camera,
        mount.maxSliceSize
      )
    );

    this.drawSlice(mount, camera, slice);

    if (!slice) {
      mount.fitWhenDrawn = true;
    } else if (mount.fitWhenDrawn) {
      mount.fitWhenDrawn = false;
      fitClippingRangeToSlice(mount);
    }

    reportSamplingState(mount);
    this.scheduleRestWork(mount);

    return drewSomething || draw.getSlice() !== undefined;
  }

  /**
   * Draws a slice and places the actor for the camera. The source sits at
   * overlay order 0; an overlay is placed in front of it, with an order read
   * again here because a remount replaces an actor (`getSliceActorDepthOrder`).
   */
  private drawSlice(
    mount: CpuSliceMount,
    camera: PlanarResolvedICamera | undefined,
    slice: PlanarCpuSlice | undefined
  ): void {
    const { ctx, displaySetId, draw, rendering } = mount;

    draw.setSlice(slice);
    rendering.overlayOrder = getSliceActorDepthOrder(
      ctx,
      displaySetId,
      draw.actor
    );
    draw.followCamera(camera, rendering.overlayOrder);
  }

  /**
   * Starts the work of a view at rest (`scheduleCpuSliceRestWork`): once
   * the view has not changed for CPU_SLICE_REST_DELAY_MS, an oblique
   * slice is sampled once more on the screen grid, one sample per device
   * pixel, when the sampler wants that (`PlanarSliceSampler.sampleFiner`), and
   * drawn. Then the neighbour slices are prefetched in idle time, nearest
   * first and in the direction of the last scroll first. A change of the view
   * stops it (`updateSlice`).
   */
  private scheduleRestWork(mount: CpuSliceMount): void {
    const { ctx, displaySetId, rendering, sampler } = mount;

    mount.cancelRestWork = scheduleCpuSliceRestWork({
      sampler,
      volume: getCpuSliceVolume(mount),
      getCamera: () => getPlanarRenderPathActiveSourceICamera(ctx),
      getInputs: () => getCpuSliceMountInputs(mount),
      getScreen: (camera) =>
        getCanvasScreenSliceGeometry(
          ctx.vtk.rasterSize ?? ctx.vtk.canvas,
          camera,
          mount.maxSliceSize
        ),
      getNeighbours: (camera) =>
        getNeighbourCameras({
          ctx,
          displaySetId,
          rendering,
          lastStep: mount.lastStep,
          camera,
        }),
      onFinerSlice: (slice) => {
        this.drawSlice(
          mount,
          getPlanarRenderPathActiveSourceICamera(ctx),
          slice
        );
        ctx.display.requestRender();
      },
      onStateChange: () => {
        if (reportSamplingState(mount)) {
          ctx.display.requestRender();
        }
      },
      delay: getRestDelay(mount, sampler),
    });
  }

  /**
   * Has vtk.js build what the layer draws with before its first slice (see
   * `drawLayersWithoutSlice`), in a task of its own after the next frame that
   * draws the pane, the first picture of the mount: the pane is drawn once
   * more into its WebGL context, without showing it and without an event,
   * with every layer of the pane that waits for this build shown as its
   * image of one texel. vtk.js then compiles the programs, makes the
   * textures and, for a translucent layer, the buffers of the translucent
   * pass, so that the frame of the first slice only uploads its pixels. Not
   * sooner, so that the first picture comes no later; in a task of
   * background priority (`inBackgroundTask`), so that the responses and the
   * decoded frames of the load go first; one pane per task, so that a
   * delivery waits for one build at most. A layer whose first slice comes
   * before the task builds all that in the frame of that slice, as it did
   * before.
   *
   * @returns the function that cancels it
   */
  private scheduleBuildBeforeFirstSlice(mount: CpuSliceMount): () => void {
    const { ctx, draw } = mount;
    const { element } = ctx.viewport;
    const { renderer } = ctx.vtk;
    let layers = layersToBuild.get(renderer);
    let cancelTask: (() => void) | undefined;

    if (!layers) {
      layers = new Set();
      layersToBuild.set(renderer, layers);
    }

    layers.add(draw);

    const build = () => {
      cancelTask = undefined;

      const waiting = [...layers];

      layers.clear();
      drawLayersWithoutSlice(
        waiting,
        () => ctx.display.drawWithoutShowing?.() ?? false
      );
    };
    const onRendered = () => {
      element.removeEventListener(Events.IMAGE_RENDERED, onRendered);
      cancelTask = inBackgroundTask(build);
    };

    element.addEventListener(Events.IMAGE_RENDERED, onRendered);

    return () => {
      element.removeEventListener(Events.IMAGE_RENDERED, onRendered);
      layers.delete(draw);
      cancelTask?.();
      cancelTask = undefined;
    };
  }

  private removeData(mount: CpuSliceMount): void {
    mount.cancelBuildBeforeFirstSlice?.();
    cancelRestWork(mount);
    mount.rendering.removeStreamingSubscriptions?.();
    mount.draw.remove(mount.ctx.vtk.renderer);
    mount.sampler.release();
  }
}

/**
 * What the layer of a mount may draw of the plane of a camera: a source draws
 * every frame, the coarse preview of a streaming volume too; an overlay
 * follows `getPlanarOverlayFrameState`. A segmentation is not a streaming
 * volume.
 */
function getCpuSliceOverlayFrames(
  mount: CpuSliceMount,
  camera: PlanarResolvedICamera | undefined
): PlanarOverlayFrameState {
  const { ctx, displaySetId, rendering } = mount;

  if (
    rendering.isSegmentationOverlay ||
    ctx.viewport.isCurrentDisplaySetId(displaySetId)
  ) {
    return 'ready';
  }

  return getPlanarOverlayFrameState(
    getCpuSliceShownVolume(mount),
    camera,
    resolveSlabThickness(rendering.appearance?.slabThickness)
  );
}

/** The key of the deliveries of the frames that the plane of a camera reads. */
function getCpuSliceDeliveryKey(
  mount: CpuSliceMount,
  camera: PlanarResolvedICamera | undefined
): string | undefined {
  const { rendering } = mount;

  return getPlanarFrameDeliveryKey(
    getCpuSliceShownVolume(mount),
    camera,
    resolveSlabThickness(rendering.appearance?.slabThickness)
  );
}

/** The volume of a mount at the dimension group that the viewport shows. */
function getCpuSliceShownVolume(mount: CpuSliceMount): IImageVolume {
  return getShownVolume(
    mount.rendering.imageVolume,
    mount.ctx.viewport.getViewState()
  );
}

/**
 * The volume that a mount samples: the volume of its rendering at the
 * dimension group that the viewport shows (`getDimensionGroupVolume`).
 */
function getCpuSliceVolume(mount: CpuSliceMount): IImageVolume {
  return getRenderVolume(
    mount.rendering.imageVolume,
    mount.ctx.viewport.getViewState()
  );
}

/**
 * The sample inputs of a mount: those of its appearance, on the nearest
 * frame while that frame alone holds data of its own position.
 */
function getCpuSliceMountInputs(mount: CpuSliceMount): PlanarCpuSliceInputs {
  const { rendering } = mount;
  const inputs = getPlanarCpuSliceInputs(
    getCpuSliceVolume(mount),
    rendering.appearance
  );
  return mount.overlayFrames === 'nearest'
    ? { ...inputs, snapToSlice: true }
    : inputs;
}

/**
 * Fits the clipping range of the camera to the first slice of a layer that
 * drew nothing when the range was last fitted (`CpuSliceMount.fitWhenDrawn`),
 * as a mount fits it to a layer that draws: the range of the slice, then
 * widened to hold every visible prop (`fitPlanarCameraClippingRange`). A
 * load update does not fit the range, so without this the range stays the
 * one of a renderer that held no slice, whose far plane can cut a slice
 * away.
 */
function fitClippingRangeToSlice(mount: CpuSliceMount): void {
  const { renderer } = mount.ctx.vtk;

  renderer.resetCameraClippingRange(mount.draw.actor.getBounds());
  fitPlanarCameraClippingRange(renderer);
}

function cancelRestWork(mount: CpuSliceMount): void {
  mount.cancelRestWork?.();
  mount.cancelRestWork = undefined;
}

/**
 * Keeps on the rendering whether the slab of the view is too large for the
 * CPU (`PlanarSliceSampler.isSlabTooLarge`), and lets the viewport update its
 * render plan when that changes. Keeps the standing reduction of such a slab
 * too (`isStandingSlabReduction`).
 *
 * @returns true when one of them changed. The sampled slice path renders again
 * after the work at rest only then, so that the fidelity event follows: a finer
 * slice renders by itself, and a render that changes no pixel would still fire
 * `IMAGE_RENDERED` and restart the debounced work of the tools about 100 ms
 * after every move of the view.
 */
export function reportSamplingState(
  mount: Pick<CpuSliceMount, 'displaySetId' | 'sampler'> & {
    ctx: Pick<CpuSliceMount['ctx'], 'viewport'>;
    rendering: Pick<PlanarVtkCpuSliceRendering, 'imageVolume'> & {
      slabTooLarge?: boolean;
      standingReduction?: boolean;
    };
  }
): boolean {
  const { ctx, displaySetId, rendering, sampler } = mount;
  const slabTooLarge = sampler.isSlabTooLarge();
  const standing = isStandingSlabReduction(
    getShownVolume(rendering.imageVolume, ctx.viewport.getViewState()),
    sampler
  );
  const standingChanged = !!rendering.standingReduction !== standing;

  rendering.standingReduction = standing;

  if (!!rendering.slabTooLarge === slabTooLarge) {
    return standingChanged;
  }

  rendering.slabTooLarge = slabTooLarge;
  ctx.viewport.refreshRenderPlan?.(displaySetId);

  return true;
}

/** @internal */
export class VtkCpuSlicePath
  implements
    RenderPathDefinition<
      PlanarViewportRenderContext,
      PlanarVtkVolumeAdapterContext
    >
{
  readonly id = 'planar:vtk-cpu-slice';
  readonly type = ViewportType.PLANAR;

  matches(data: LoadedData, options: DataAddOptions): boolean {
    return (
      data.type === 'image' &&
      options.renderMode === PlanarRenderModeId.VTK_CPU_SLICE
    );
  }

  createRenderPath() {
    return new VtkCpuSliceRenderPath();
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

/**
 * The largest width or height of a slice that this path draws: the largest 2D
 * texture of the device (`maxTextureSize` of the capability profile), or
 * MAX_SCREEN_SLICE_SIZE without a WebGL profile. An oblique slice and the
 * screen grid are then sampled at full resolution up to what the GPU can hold.
 */
export function getCpuSliceMaxSize(): number {
  const { webgl, maxTextureSize } = getRenderingCapabilities();

  return webgl && maxTextureSize > 0 ? maxTextureSize : MAX_SCREEN_SLICE_SIZE;
}

/**
 * Reads the fidelity of a sampled slice. The sampler reads the full-resolution
 * voxels, so the record is the record of the full grid, as for the CPU volume
 * path, and a later delivery replaces the data while the volume loads. A
 * picture that is not the slab of the view yet is pending as a loading picture
 * is (`PlanarSliceSampler.hasPendingWork`). A slab too large for the CPU that
 * nothing replaces any more is a standing reduction.
 *
 * @param shownVolume - the volume at the dimension group that the viewport shows
 */
export function refreshCpuSliceFidelity(
  rendering: Pick<
    PlanarVtkCpuSliceRendering,
    | 'imageVolume'
    | 'voxelQuality'
    | 'qualityPending'
    | 'standingReduction'
    | 'fullGrid'
    | 'fidelityIssues'
  >,
  sampler: PlanarSliceSampler,
  shownVolume: IImageVolume = rendering.imageVolume
): void {
  const { imageVolume } = rendering;

  rendering.voxelQuality = shownVolume.getVoxelQuality?.();
  rendering.fidelityIssues = fidelityIssuesOfVolume(imageVolume);
  rendering.qualityPending = isSlicePending(shownVolume, sampler);
  rendering.standingReduction = isStandingSlabReduction(shownVolume, sampler);
  rendering.fullGrid = imageVolume.voxelGrid;
}

/** Whether new voxels or more work of the sampler still replace a picture. */
function isSlicePending(
  shownVolume: IImageVolume,
  sampler: PlanarSliceSampler
): boolean {
  return isShownDataLoading(shownVolume) || sampler.hasPendingWork();
}

/**
 * Whether a picture stays a coarser stand-in for a slab that is too large for the
 * CPU: only a move of the view, new voxels or another slab replace it.
 */
function isStandingSlabReduction(
  shownVolume: IImageVolume,
  sampler: PlanarSliceSampler
): boolean {
  return sampler.isSlabTooLarge() && !isSlicePending(shownVolume, sampler);
}
