import { getEffectiveRenderBackend } from '../../../init';
import type { EffectiveRenderBackend } from '../../../types/RenderBackendRegistry';
import {
  getRenderBackendForRenderMode,
  isVolumeRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { LoadedData } from '../ViewportArchitectureTypes';
import {
  hasSameMountInputs,
  type PlanarDataLoad,
  type PlanarDataLoadContext,
} from './planarDataLoad';
import type PlanarGpuSlabHolds from './PlanarGpuSlabHolds';
import { noteImageTextureSize } from './planarImageTextureLimit';
import type { PlanarDataBinding } from './PlanarMountedData';
import {
  drawsFromOwnVolume,
  getImageIdIndexOfInitialViewReference,
} from './planarMountOptions';
import type PlanarMountRecords from './PlanarMountRecords';
import { readRegisteredDescriptor } from './PlanarMountRecords';
import {
  defaultPlanarRenderPathDecisionService,
  type PlanarRenderPathDecisionOptions,
} from './PlanarRenderPathDecisionService';
import { selectPlanarRenderPath } from './planarRenderPathSelector';
import type {
  PlanarDataProvider,
  PlanarDisplaySetAppearance,
  PlanarEffectiveRenderMode,
  PlanarMountOptions,
  PlanarPayload,
  PlanarViewportRenderContext,
  PlanarViewState,
} from './PlanarViewportTypes';

export type PlanarDataLoaderHost = {
  viewportId: string;
  renderingEngineId: string;
  renderContext: Pick<PlanarViewportRenderContext, 'cpu'>;
  bindings: ReadonlyMap<string, PlanarDataBinding>;
  records: PlanarMountRecords;
  gpuSlabHolds: PlanarGpuSlabHolds;
  getDataProvider(): PlanarDataProvider;
  /** The stored appearance of a display set, also before it is mounted. */
  getAppearance(displaySetId: string): PlanarDisplaySetAppearance | undefined;
  getViewState(): PlanarViewState;
  /** The render mode of the source, if one is mounted. */
  getSourceRenderMode(): PlanarEffectiveRenderMode | undefined;
  /** Whether a WebGL draw of the viewport threw (`recordFailedDraw`). */
  hasFailedDraw(): boolean;
  /** The orientation that the options of a mount or of the viewport ask for. */
  resolveRequestedOrientation(
    orientation: PlanarMountOptions['orientation'],
    imageIds: string[]
  ): PlanarViewState['orientation'];
};

/**
 * Chooses the render path of a display set and loads its data for it. It
 * collects what `PlanarRenderPathDecisionService` decides from: the options of
 * the mount, the appearance, the source, the canvas and the viewport. It keeps
 * nothing.
 */
class PlanarDataLoader {
  constructor(private readonly host: PlanarDataLoaderHost) {}

  /**
   * Choose a render path and load the data. A provider can create the cached
   * volume during loading. Check its pixel type and dimensions again before
   * selecting the texture. Both renderers use the same data.
   *
   * With `context.loaded`, what this gave for the display set before
   * `setDisplaySets` removed the shown display sets, it gives that again when
   * the inputs from the mounted display sets are the same
   * (`hasSameMountInputs`) and the configuration gives the same backend as at
   * that decision (a `setRenderBackend` meanwhile changes it), so the decision
   * runs once. Else it decides again, and data that was loaded for the volume
   * path keeps that path. It takes the loaded data with the render mode of the
   * new decision in place of a load; only when the new decision moves a display
   * set that was loaded as images to the volume path (a slab that came
   * meanwhile) it loads again. With `loaded` it reads the registration that the
   * load had, so a registration that goes or changes after the load does not
   * count.
   *
   * Without `loaded` it reads the registration once (`context.descriptor`,
   * which a remount of a mounted display set gives in its place) and gives it
   * to the data provider with the `initialImageIdIndex` of the options. The
   * decision takes the mount option `appearance` over the stored appearance, so
   * a slab that the mount asks for chooses the path. The context says what the
   * viewport knows beside the options: whether the display set keeps or takes
   * the volume path, or keeps the frame path (`PlanarDataLoadContext`). An
   * overlay of other images prefers the volume path whatever the path of the
   * source (`drawsFromOwnVolume`).
   */
  async load(
    displaySetId: string,
    options: PlanarMountOptions,
    context: PlanarDataLoadContext = {}
  ): Promise<PlanarDataLoad> {
    const { loaded } = context;
    const dataSet =
      loaded?.dataSet ??
      context.descriptor ??
      readRegisteredDescriptor(displaySetId);
    const resolvedOrientation = this.host.resolveRequestedOrientation(
      options.orientation,
      dataSet.imageIds
    );
    const storedAppearance = this.host.getAppearance(displaySetId);
    const preferVolumePath = loaded
      ? loaded.decisionOptions.preferVolumePath
      : Boolean(context.preferVolumePath) ||
        drawsFromOwnVolume(dataSet, options.role);
    const decisionOptions: PlanarRenderPathDecisionOptions = {
      ...this.getDecisionOptions(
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
      this.host.renderingEngineId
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
        : await this.host.getDataProvider().load(displaySetId, {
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
   * The inputs of the render-path decision for one display set, with the stored
   * appearance of the display set, or the given one. A mount gives the stored
   * appearance with its option `appearance` over it, so a slab that the mount
   * asks for chooses the path of the first draw.
   *
   * Only the source may draw the acquired frames of a reduced volume.
   */
  getDecisionOptions(
    displaySetId: string,
    options: PlanarMountOptions,
    orientation: PlanarViewState['orientation'],
    appearance = this.host.getAppearance(displaySetId)
  ): PlanarRenderPathDecisionOptions {
    // resize() sizes the CPU canvas in device pixels for both backends.
    // The context pool sizes the VTK canvas only when it copies a frame.
    const { canvas } = this.host.renderContext.cpu;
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
      renderingEngineId: this.host.renderingEngineId,
      drawFailed: this.host.hasFailedDraw(),
      viewportId: this.host.viewportId,
      dimensionGroupNumber: this.host.getViewState().dimensionGroupNumber,
      role: options.role,
      holdsGpuSlab: this.host.gpuSlabHolds.has(displaySetId),
    };
  }

  /**
   * Whether the volume slice path of `displaySetId` may draw the acquired
   * frames (`PlanarRenderPathDecisionService.canDrawAcquiredFrames`). The
   * render path reads this at each change of the view or the appearance.
   */
  canDrawAcquiredFrames(displaySetId: string): boolean {
    const binding = this.host.bindings.get(displaySetId);
    const mounted = this.host.records.get(displaySetId);

    if (!binding || !mounted) {
      return false;
    }

    return defaultPlanarRenderPathDecisionService.canDrawAcquiredFrames(
      mounted.descriptor,
      this.getDecisionOptions(
        displaySetId,
        {
          ...mounted.options,
          role: binding.role,
        },
        this.host.getViewState().orientation
      )
    );
  }

  /**
   * Backend an overlay mount inherits when it carries no explicit
   * renderBackend: the source binding's mounted backend. Source and overlays
   * must render through the same backend -- each backend draws to its own
   * canvas and skips the other's actors -- and the source may be pinned
   * per-mount to a backend that differs from the global configuration. Returns
   * undefined for source mounts (they resolve on their own) and when no source
   * is mounted yet, leaving the global configuration to decide.
   */
  private getInheritedOverlayRenderBackend(
    role: PlanarMountOptions['role']
  ): EffectiveRenderBackend | undefined {
    if (role === 'source') {
      return undefined;
    }

    return getRenderBackendForRenderMode(this.host.getSourceRenderMode());
  }
}

export default PlanarDataLoader;
