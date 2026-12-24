import {
  getDefaultVolumeVOISync,
  getVolumeVOIShape,
} from '../../helpers/setDefaultVolumeVOI';
import '@kitware/vtk.js/Rendering/Profiles/Volume';
import type vtkVolumeMapper from '@kitware/vtk.js/Rendering/Core/VolumeMapper';
import { ViewportType } from '../../../enums';
import type { IImageData, IImageVolume, Point2, Point3 } from '../../../types';
import uuidv4 from '../../../utilities/uuidv4';
import { createVolumeActorOfVolume } from '../../helpers/createVolumeActor';
import {
  idleSampleDistanceMultiplierOf,
  sampleDistanceOf,
  sampleDistanceRatiosOf,
} from '../../helpers/createVolumeMapper';
import {
  defaultVolumeStrategyProvider,
  selectFirstReadyStrategy,
} from '../../helpers/volumeRenderStrategy';
import type {
  SelectVolumeStrategy,
  VolumeStrategyProvider,
  VolumeStrategyProvisionReason,
} from '../../helpers/volumeRenderStrategy';
import { getShownVolume } from '../volumeDimensionGroup';
import * as lifecycle from '../../helpers/volumeStrategyLifecycle';
import type { VolumeStrategyHooks } from '../../helpers/volumeStrategyLifecycle';
import {
  canvasToWorldContextPool,
  worldToCanvasContextPool,
} from '../../helpers/vtkCanvasCoordinateTransforms';
import type {
  DataAddOptions,
  LoadedData,
  RenderPathAttachment,
  RenderPathDefinition,
  RenderPath,
} from '../ViewportArchitectureTypes';
import type {
  Volume3DCamera,
  Volume3DDisplaySetAppearance,
  Volume3DViewportRenderContext,
  Volume3DVolumePayload,
  Volume3DVolumeRendering,
  Volume3DVtkVolumeAdapterContext,
} from './VolumeViewport3DTypes';
import applyVolume3DCamera, {
  fitVolume3DClippingRange,
} from './applyVolume3DCamera';
import { applyVolume3DAppearance } from './applyVolume3DAppearance';
import { getInitialVolume3DCamera } from './vtkVolume3DInitialCamera';
import { isSegmentationOverlayData } from '../renderingFidelity';

/** @internal */
export class VtkVolume3DRenderPath
  implements RenderPath<Volume3DVtkVolumeAdapterContext>
{
  /**
   * The provider that builds the strategies of this render path, and the
   * function that chooses the strategy of one render.
   *
   * A new render type defines its own provider, and that is how a new render
   * type defines new texture sets. A render component that implements phases
   * supplies its own selection. The vtk-wasm path will use one: it reads a
   * coarse maximum-value texture in a first pass to find the bricks that hold
   * no air, and then draws those.
   */
  private readonly hooks: VolumeStrategyHooks<Volume3DVolumeRendering>;

  constructor(
    provideStrategies: VolumeStrategyProvider = defaultVolumeStrategyProvider,
    selectStrategy: SelectVolumeStrategy = selectFirstReadyStrategy
  ) {
    this.hooks = {
      provideStrategies,
      selectStrategy,
      onBind: bindSampleDistance,
    };
  }

  async addData(
    ctx: Volume3DVtkVolumeAdapterContext,
    data: LoadedData,
    options: DataAddOptions
  ): Promise<RenderPathAttachment<Volume3DDisplaySetAppearance>> {
    const payload: Volume3DVolumePayload =
      data as unknown as LoadedData<Volume3DVolumePayload>;
    const hadVolume = ctx.vtk.renderer.getVolumes().length > 0;
    const actor = await createVolumeActorOfVolume(
      payload.imageVolume,
      { volumeId: payload.volumeId, ...this.hooks },
      ctx.viewportId
    );
    const mapper = actor.getMapper() as vtkVolumeMapper;

    ctx.vtk.renderer.addVolume(actor);
    if (!hadVolume) {
      const initialCamera = getInitialVolume3DCamera(ctx, payload.imageVolume);

      if (initialCamera) {
        applyVolume3DCamera(ctx, initialCamera);
      }
    }
    fitVolume3DClippingRange(ctx);

    // A sigmoid's sampled transfer function extends beyond the DICOM window.
    const voi = getDefaultVolumeVOISync(payload.imageVolume);
    const shape = voi ?? getVolumeVOIShape(payload.imageVolume);
    const defaultRange = actor
      .getProperty()
      .getRGBTransferFunction(0)
      .getRange();

    const rendering: Volume3DVolumeRendering = {
      renderMode: 'vtkVolume3d',
      actorEntryUID: uuidv4(),
      actor,
      defaultVOILUT: shape.voiLUT,
      defaultVOILUTFunction: shape.voiLUTFunction,
      defaultVOIRange:
        voi?.voiRange ??
        (defaultRange
          ? { lower: defaultRange[0], upper: defaultRange[1] }
          : undefined),
      imageVolume: payload.imageVolume,
      mapper,
      viewportId: ctx.viewportId,
      renderingEngineId: ctx.renderingEngineId,
      excludeFromFidelity: isSegmentationOverlayData(
        payload as { reference?: { kind?: string } },
        options
      ),
    };
    rendering.refreshFidelity = () => lifecycle.refreshFidelity(rendering);

    this.provisionStrategies(rendering, 'initial');
    this.applyStrategy(rendering);

    rendering.removeStreamingSubscriptions = lifecycle.subscribeToVolumeEvents(
      payload.volumeId,
      (eventType) => {
        lifecycle.onVolumeData(rendering, eventType, this.hooks);
        ctx.display.requestRender();
      }
    );

    return {
      rendering,
      updateAppearance: (props) => {
        this.updateAppearance(rendering, props);
      },
      applyViewState: (camera) => {
        this.applyViewState(ctx, camera);
        lifecycle.applyDimensionGroup(
          rendering,
          camera as Volume3DCamera,
          this.hooks
        );
      },
      getFrameOfReferenceUID: () => {
        return this.getFrameOfReferenceUID(rendering);
      },
      getImageData: () => {
        return this.getImageData(rendering);
      },
      render: () => {
        this.render(ctx, rendering);
      },
      resize: () => {
        this.resize(ctx);
      },
      removeData: () => {
        this.removeData(ctx, rendering);
      },
    };
  }

  private updateAppearance(
    rendering: Volume3DVolumeRendering,
    props: unknown
  ): void {
    applyVolume3DAppearance(
      rendering,
      props as Volume3DDisplaySetAppearance | undefined
    );
  }

  private applyViewState(
    ctx: Volume3DVtkVolumeAdapterContext,
    camera: unknown
  ): void {
    applyVolume3DCamera(ctx, camera as Partial<Volume3DCamera> | undefined);
  }

  private canvasToWorld(
    ctx: Volume3DVtkVolumeAdapterContext,
    canvasPos: Point2
  ): Point3 {
    return canvasToWorldContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      canvasPos,
    });
  }

  private worldToCanvas(
    ctx: Volume3DVtkVolumeAdapterContext,
    worldPos: Point3
  ): Point2 {
    return worldToCanvasContextPool({
      canvas: ctx.vtk.canvas,
      renderer: ctx.vtk.renderer,
      worldPos,
    });
  }

  private getFrameOfReferenceUID(
    rendering: Volume3DVolumeRendering
  ): string | undefined {
    return rendering.imageVolume.metadata?.FrameOfReferenceUID;
  }

  private getImageData(
    rendering: Volume3DVolumeRendering
  ): IImageData | undefined {
    return buildVolumeImageData(
      getShownVolume(rendering.imageVolume, rendering)
    );
  }

  private render(
    ctx: Volume3DVtkVolumeAdapterContext,
    rendering?: Volume3DVolumeRendering
  ): void {
    if (rendering) {
      this.applyStrategy(rendering);
    }

    ctx.display.requestRender();
  }

  private resize(ctx: Volume3DVtkVolumeAdapterContext): void {
    ctx.display.requestRender();
  }

  private removeData(
    ctx: Volume3DVtkVolumeAdapterContext,
    rendering: Volume3DVolumeRendering
  ): void {
    lifecycle.releaseStrategies(rendering);
    rendering.removeStreamingSubscriptions?.();
    ctx.vtk.renderer.removeVolume(rendering.actor);
  }

  private provisionStrategies(
    rendering: Volume3DVolumeRendering,
    reason: VolumeStrategyProvisionReason
  ): void {
    lifecycle.provisionStrategies(
      rendering,
      this.hooks.provideStrategies,
      reason
    );
  }

  private applyStrategy(rendering: Volume3DVolumeRendering): void {
    lifecycle.applyStrategy(rendering, this.hooks);
  }
}

/**
 * Sets the sample distance from the grid of a newly bound texture, and records
 * the current and the idle sample distance (FIDELITY-RECORD-6).
 */
function bindSampleDistance(
  rendering: Volume3DVolumeRendering,
  textureChanged: boolean
): void {
  const { mapper, boundTexture } = rendering;
  const imageData = textureChanged ? mapper.getInputData?.() : undefined;

  if (imageData) {
    mapper.setSampleDistance(
      sampleDistanceOf(
        imageData,
        boundTexture,
        idleSampleDistanceMultiplierOf(mapper)
      )
    );
  }

  const ratios = sampleDistanceRatiosOf(mapper, boundTexture);
  rendering.sampleDistanceLod = ratios.current;
  rendering.sampleDistanceIdle = ratios.idle;
}

/** @internal */
export class VtkVolume3DPath
  implements
    RenderPathDefinition<
      Volume3DViewportRenderContext,
      Volume3DVtkVolumeAdapterContext
    >
{
  readonly id = 'volume3d:vtk-volume';
  readonly type = ViewportType.VOLUME_3D;

  matches(data: LoadedData, options: DataAddOptions): boolean {
    return data.type === 'image' && options.renderMode === 'vtkVolume3d';
  }

  createRenderPath() {
    return new VtkVolume3DRenderPath();
  }

  selectContext(
    rootContext: Volume3DViewportRenderContext
  ): Volume3DVtkVolumeAdapterContext {
    return rootContext;
  }
}

function buildVolumeImageData(
  imageVolume: IImageVolume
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
