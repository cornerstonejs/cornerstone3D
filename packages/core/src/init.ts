import { getRenderingEngines } from './RenderingEngine/getRenderingEngine';
let csRenderInitialized = false;
import deepMerge from './utilities/deepMerge';
import type {
  Cornerstone3DConfig,
  LossyDownsampling,
  TextureMode,
} from './types';
import CentralizedWebWorkerManager from './webWorkerManager/webWorkerManager';
import {
  getRenderingCapabilities,
  setCpuRenderingChosenReader,
  setMaxTextureEdgeReader,
} from './utilities/renderingCapabilities';
import isIOS from './utilities/isIOS';
import { whenWebGLAvailable } from './utilities/webglAvailability';
import triggerEvent from './utilities/triggerEvent';
import eventTarget from './eventTarget';
import {
  Events,
  RenderBackends,
  RenderingEngineModeEnum,
  ViewportType,
  VoxelManagerEnum,
} from './enums';
import type { RenderBackendValue } from './enums';
import { isRegisteredRenderBackend } from './RenderingEngine/helpers/renderBackendRegistry';
import type { EffectiveRenderBackend } from './types/RenderBackendRegistry';
import { coreLog } from './utilities/logger';

const log = coreLog.getLogger('init');

// TODO: change config into a class with methods to better control get/set
const defaultConfig: Cornerstone3DConfig = {
  isMobile: false, // is mobile device
  dangerouslyDisableFidelityIndicator: false,
  rendering: {
    // GPU rendering options
    preferSizeOverAccuracy: false,
    // Use new method by default for accurate full-width display
    useLegacyCameraFOV: false,
    strictSliceSpacing: true,
    sliceStepMeasure: 'l1',
    /**
     * The rendering engine mode to use.
     * 'contextPool' is the a rendering engine that uses sequential rendering, pararllization and has enhanced support/performance for multi-monitor and high resolution displays.
     * 'tiled' is a rendering engine that uses tiled rendering.
     */
    renderingEngineMode: RenderingEngineModeEnum.ContextPool,

    /**
     * The number of WebGL contexts to create. This is used for parallel rendering.
     * The default value is 7, which is suitable for mobile/desktop.
     */
    webGlContextCount: 7,
    planar: {
      /**
       * Render backend for planar viewports: 'gpu' | 'cpu' pin the
       * backend, 'auto' resolves it from capability detection at init().
       * See setRenderBackend().
       */
      renderBackend: RenderBackends.Auto,
      textureMode: 'auto',
      cpuSlab: {
        maxThicknessMm: 10,
        maxVoxelSamples: 25_000_000,
      },
      cpuVolume: {
        useViewportSamplingForLinear: true,
        volumeModifiedThrottleMs: 5000,
      },
    },
    volumeRendering: {
      /** Multiplier for the calculated sample distance */
      sampleDistanceMultiplier: 1,
    },
    lossyDownsampling: {
      final: false,
      interactive: true,
      interleavedLoading: true,
    },
  },

  segmentation: {
    /**
     * Labelmaps get a full frame buffer unless a host opts into RLE, which
     * changes what its own code reads out of a labelmap (see the type docs).
     */
    labelmapVoxelRepresentation: VoxelManagerEnum.Volume,
  },

  debug: {
    /**
     * Wether or not to show the stats overlay for debugging purposes, stats include:
     * - FPS Frames rendered in the last second. The higher the number the better.
     * - MS Milliseconds needed to render a frame. The lower the number the better.
     * - MB MBytes of allocated memory. (Run Chrome with --enable-precise-memory-info)
     */
    statsOverlay: false,
    fidelityIndicatorDebug: false,
  },

  /**
   * Imports peer modules.
   * This may just fallback to the default import, but many packaging
   * systems don't deal with peer imports properly.
   */
  peerImport: (_moduleId) => null,
};

let config: Cornerstone3DConfig = {
  ...defaultConfig,
  rendering: { ...defaultConfig.rendering },
  segmentation: { ...defaultConfig.segmentation },
};

setMaxTextureEdgeReader(
  () => config.rendering?.autoGpuSettings?.maxTextureEdge
);
setCpuRenderingChosenReader(() => getRenderBackend() === RenderBackends.CPU);

let webWorkerManager: CentralizedWebWorkerManager | null = null;

/** Set by init() when the device has no WebGL. */
let webGLUnavailable = false;

/** Only a page that starts during a block needs a temporary drawing path. */
let initialWebGLWait: Promise<void> | undefined;

function _hasNorm16TextureSupport() {
  const capabilities = getRenderingCapabilities();
  return capabilities.norm16 && capabilities.norm16Linear;
}

/**
 * Initialize the cornerstone-core. This function runs the GPU capability
 * detection (WebGL2 availability, texture-format probes -- cached across page
 * loads, see `getRenderingCapabilities`) which the 'auto' render backend and
 * texture-format decisions resolve against.
 *
 * If no WebGL2 context is available, rendering falls back to the CPU for
 * supported operations.
 *
 * @param configuration - A configuration object
 * @returns true if cornerstone has been initialized successfully.
 * @category Initialization
 */
function init(configuration = config): boolean {
  if (csRenderInitialized) {
    return csRenderInitialized;
  }

  validateTextureMode(configuration.rendering?.planar?.textureMode);
  // merge configs
  config = deepMerge(defaultConfig, normalizeConfiguration(configuration));

  // mobile safe
  if (config.isMobile) {
    config.rendering.webGlContextCount = 1;
  }

  if (isIOS()) {
    if (configuration.rendering?.preferSizeOverAccuracy) {
      config.rendering.preferSizeOverAccuracy = true;
    } else if (
      // The texture probe of this check opens a WebGL context, which CPU
      // rendering does not need.
      getRenderBackend() !== RenderBackends.CPU &&
      !_hasNorm16TextureSupport()
    ) {
      log.info(
        'norm16 texture not supported, you can turn on the preferSizeOverAccuracy flag to use native data type, but be aware of the inaccuracy of the rendering in high bits'
      );
    }
  }

  const capabilities = getRenderingCapabilities();

  // A blocked device still has a GPU profile. Draw auto planar layers now
  // and reconsider them when the browser allows new contexts again.
  if (capabilities.webglBlocked) {
    const wait = whenWebGLAvailable();
    initialWebGLWait = wait;
    wait.then(() => {
      if (wait !== initialWebGLWait) {
        return;
      }
      initialWebGLWait = undefined;
      if (!getRenderingCapabilities().webgl) {
        log.info(
          'CornerstoneRender: no GPU after the wait for WebGL, using CPU rendering'
        );
        webGLUnavailable = true;
        setRenderBackend(RenderBackends.CPU);
      } else {
        _updateRenderingPipelinesForAllViewports(isPlanarViewport);
      }
    });
  }

  webGLUnavailable = !capabilities.webgl;
  if (webGLUnavailable) {
    log.info('CornerstoneRender: GPU not detected, using CPU rendering');
  } else {
    log.info('CornerstoneRender: using GPU rendering');

    if (capabilities.softwareRasterizer) {
      log.info(
        `CornerstoneRender: software rasterizer detected (${capabilities.renderer}), GPU rendering may be slow`
      );
    }
  }

  csRenderInitialized = true;

  if (!webWorkerManager) {
    webWorkerManager = new CentralizedWebWorkerManager();
  }

  return csRenderInitialized;
}

/**
 * Whether norm16 (16-bit normalized integer) textures are usable, based on
 * the probed capability profile.
 */
function getCanUseNorm16Texture(): boolean {
  return _hasNorm16TextureSupport();
}

/**
 * Returns the configured render backend preference for planar
 * BaseViewport-based viewports ('auto' | 'gpu' | 'cpu' | a backend
 * registered via `registerRenderBackend()`), stored at
 * `rendering.planar.renderBackend`. Use {@link getEffectiveRenderBackend}
 * for the resolved concrete-backend decision.
 * @category Initialization
 */
function getRenderBackend(): RenderBackendValue {
  return config.rendering.planar?.renderBackend ?? RenderBackends.Auto;
}

/**
 * Whether init() found no WebGL on this device. The rendering engines then
 * make no WebGL context, and the 'auto' render backend draws on the CPU. It
 * is the decision of the library: an application that wants the CPU on a
 * device with WebGL sets `rendering.planar.renderBackend` to 'cpu', and the
 * engines then make no WebGL context either until a viewport draws through
 * WebGL.
 * @internal
 */
function isWebGLUnavailable(): boolean {
  return webGLUnavailable;
}

/**
 * Resolves the 'auto' backend. Planar views use CPU when WebGL is absent,
 * during a startup wait for WebGL, or after a lost context (`recordLostContext`).
 * Exposed for per-display-set `renderBackend: 'auto'` overrides, which
 * resolve against this regardless of the configured global pin.
 * @category Initialization
 */
function resolveAutoRenderBackend(
  renderingEngineId?: string
): EffectiveRenderBackend {
  return isWebGLUnavailable() ||
    initialWebGLWait ||
    hasLostContext(renderingEngineId)
    ? RenderBackends.CPU
    : RenderBackends.GPU;
}

// A rendering engine can own multiple contexts. Slots and engine IDs are
// reused, so each attachment owns a distinct recovery callback until detach.
type RetryContext = () => void;
const lostContexts = new Map<string, Set<RetryContext>>();

/** @internal */
function recordLostContext(
  renderingEngineId: string,
  context: RetryContext
): void {
  let contexts = lostContexts.get(renderingEngineId);
  if (contexts) {
    contexts.add(context);
    return;
  }
  lostContexts.set(renderingEngineId, new Set([context]));
  log.warn(
    `WebGL context unavailable on ${renderingEngineId}. Automatic planar rendering will use Canvas until recovery.`
  );
  _updateRenderingPipelinesForAllViewports(isPlanarViewport, renderingEngineId);
}

/** @internal */
function clearLostContext(
  renderingEngineId: string,
  context: RetryContext
): void {
  const contexts = lostContexts.get(renderingEngineId);
  if (contexts?.delete(context) && !contexts.size) {
    lostContexts.delete(renderingEngineId);
    _updateRenderingPipelinesForAllViewports(
      isPlanarViewport,
      renderingEngineId
    );
  }
}

/** @internal With no engine ID, report whether any engine has fallen back. */
function hasLostContext(renderingEngineId?: string): boolean {
  return renderingEngineId === undefined
    ? lostContexts.size > 0
    : lostContexts.has(renderingEngineId);
}

type ViewportWithPipeline = { updateRenderingPipeline(): void };
let viewportsWithFailedDraw = new WeakSet<ViewportWithPipeline>();

/**
 * Records that the WebGL draw of a planar viewport threw while its context
 * worked, for example because a shader does not compile, and runs the render
 * path decision of the viewport again. Its 'auto' render backend is then the
 * CPU, until {@link retryGpu}, a new choice with {@link setRenderBackend} or a
 * restore of its context.
 *
 * @internal
 */
function recordFailedDraw(viewport: ViewportWithPipeline): void {
  if (!viewportsWithFailedDraw.has(viewport)) {
    viewportsWithFailedDraw.add(viewport);
    viewport.updateRenderingPipeline();
  }
}

/** @internal Lets a viewport of `recordFailedDraw` draw with WebGL again. */
function clearFailedDraw(viewport: ViewportWithPipeline): void {
  if (viewportsWithFailedDraw.delete(viewport)) {
    viewport.updateRenderingPipeline();
  }
}

/** @internal Whether the WebGL draw of a viewport threw (`recordFailedDraw`). */
function hasFailedDraw(viewport: ViewportWithPipeline): boolean {
  return viewportsWithFailedDraw.has(viewport);
}

const warnedUnregisteredBackends = new Set<string>();

/**
 * Returns the effective render backend for BaseViewport-based viewports:
 * the configured concrete-backend pin (any backend registered via
 * `registerRenderBackend()`, e.g. 'gpu' or 'cpu'), or the resolved 'auto'
 * decision.
 *
 * Pass `override` to resolve a per-mount `renderBackend` option with the same
 * precedence: a registered backend pins the result, 'auto' resolves from
 * capability detection even when the global backend is pinned, and undefined
 * falls back to the global configuration. Pass the rendering engine ID
 * to consider only the contexts used by this engine during recovery.
 * @category Initialization
 */
function getEffectiveRenderBackend(
  override?: RenderBackendValue,
  renderingEngineId?: string
): EffectiveRenderBackend {
  const backend = override ?? getRenderBackend();

  if (backend !== RenderBackends.Auto) {
    if (isRegisteredRenderBackend(backend)) {
      return backend as EffectiveRenderBackend;
    }

    // setRenderBackend() rejects unknown values, but a typo in
    // init(configuration) or an override selected before its backend is
    // registered would otherwise be silently downgraded to 'auto'.
    if (!warnedUnregisteredBackends.has(backend)) {
      warnedUnregisteredBackends.add(backend);
      log.warn(
        `[getEffectiveRenderBackend] Unregistered render backend "${backend}"; ` +
          `falling back to 'auto'. Register custom backends with registerRenderBackend().`
      );
    }
  }

  return resolveAutoRenderBackend(renderingEngineId);
}

/**
 * Sets the global render backend for BaseViewport-based viewports and
 * live-switches all mounted viewports to the new backend in place: viewport
 * ids, mounted data, cameras, the appearance of each display set and tool annotations are
 * preserved; only the render paths are rebuilt. The switch is reversible in
 * both directions at runtime.
 *
 * Automatic rendering can move to Canvas during context loss.
 * Explicit preferences are preserved across recovery.
 *
 * Emits RENDER_BACKEND_CHANGED on the eventTarget when the value changes.
 *
 * @param backend - 'auto' or any backend registered via
 * `registerRenderBackend()` (built-ins: 'gpu' | 'cpu')
 * @param reason - Optional human-readable reason carried on the change event
 * (e.g. 'webgl-context-lost').
 * @category Initialization
 */
function setRenderBackend(backend: RenderBackendValue, reason?: string): void {
  if (backend !== RenderBackends.Auto && !isRegisteredRenderBackend(backend)) {
    throw new Error(
      `[setRenderBackend] Invalid render backend: ${String(backend)}. ` +
        `Register custom backends with registerRenderBackend() before selecting them.`
    );
  }

  const previous = getRenderBackend();

  if (previous === backend) {
    return;
  }

  // Replace (not mutate) the planar object: before init() it may still be
  // the shared defaultConfig reference. Unlike the deprecated toggles, this
  // must NOT mark the library initialized: a pre-init call would otherwise
  // turn the later init(configuration) into a no-op, silently dropping the
  // user's configuration and the no-WebGL CPU fallback.
  config.rendering.planar = {
    ...config.rendering.planar,
    renderBackend: backend,
  };
  viewportsWithFailedDraw = new WeakSet();
  _updateRenderingPipelinesForAllViewports();

  triggerEvent(eventTarget, Events.RENDER_BACKEND_CHANGED, {
    previous,
    current: backend,
    effectiveBackend: getEffectiveRenderBackend(),
    reason,
  });
}

/** @internal */
function validateTextureMode(mode: unknown): void {
  if (mode !== undefined && mode !== 'auto' && mode !== '2d' && mode !== '3d') {
    throw new TypeError("textureMode must be 'auto', '2d' or '3d'");
  }
}

/**
 * Set the texture preference for mounted and future planar images. Per-mount
 * choices still win. A change preserves the camera, data and tool state.
 * 'auto' uses a sampled plane for thin slabs and considers 3D for thicker
 * slabs. A request for '3d' still respects hardware and precision limits.
 * This does not switch rendering backends.
 * @category Initialization
 */
function setTextureMode(mode: TextureMode): void {
  if (mode === undefined) {
    throw new TypeError('A textureMode is required');
  }
  validateTextureMode(mode);
  if ((config.rendering?.planar?.textureMode ?? 'auto') === mode) {
    return;
  }
  config.rendering.planar = { ...config.rendering.planar, textureMode: mode };
  _updateRenderingPipelinesForAllViewports(isPlanarViewport);
}

const failedVolumeTextureIds = new Set<string>();

/** Whether a viewport is a planar next viewport, the one the router serves. */
function isPlanarViewport(viewport: { type: string }): boolean {
  return viewport.type === ViewportType.PLANAR;
}

/**
 * Records that the 3D texture of a volume failed on this page, and runs the
 * render path decision of the planar next viewports again after the current
 * task, so no remount starts inside a render. The
 * router then samples the slabs of that volume on the CPU. The record stays
 * until {@link retryGpu} or a new page load.
 *
 * @param volumeId - the volume whose 3D texture failed
 * @internal
 */
function recordVolumeTextureFailure(volumeId: string): void {
  if (!volumeId || failedVolumeTextureIds.has(volumeId)) {
    return;
  }

  failedVolumeTextureIds.add(volumeId);
  log.warn(
    `the 3D texture of the volume ${volumeId} failed. Its slabs will be sampled on the CPU`
  );
  setTimeout(() => {
    _updateRenderingPipelinesForAllViewports(isPlanarViewport);
  }, 0);
}

/**
 * Whether the 3D texture of a volume failed on this page
 * (`recordVolumeTextureFailure`).
 * @internal
 */
function hasVolumeTextureFailed(volumeId: string | undefined): boolean {
  return !!volumeId && failedVolumeTextureIds.has(volumeId);
}

/**
 * Retries failed textures and failed draws, and asks each lost context to
 * recover. An engine stays on Canvas while WebGL still reports a context
 * loss. Restoring the last context automatically enables GPU rendering on
 * that engine again.
 *
 * @experimental
 * @category Initialization
 */
function retryGpu(): void {
  failedVolumeTextureIds.clear();
  viewportsWithFailedDraw = new WeakSet();
  // Recovery can detach a window and change this map synchronously.
  const retries = Array.from(lostContexts.values()).flatMap((set) => [...set]);
  for (const retry of retries) retry();
  _updateRenderingPipelinesForAllViewports(isPlanarViewport);
}

function setPreferSizeOverAccuracy(status: boolean): void {
  config.rendering.preferSizeOverAccuracy = status;
  csRenderInitialized = true;
  _updateRenderingPipelinesForAllViewports();
}

/**
 * Keep the float values of rescaled data even when a 3D texture cannot
 * filter them. Planar rendering can sample the volume in memory. Preserve
 * the existing fallback for iOS when no WebGL profile can be obtained.
 */
function canRenderFloatTextures(): boolean {
  return getRenderingCapabilities().webgl || !isIOS();
}

/**
 *
 * Returns whether or not cornerstone-core has been initialized.
 * @returns true if the cornerstone render has been initialized.
 * @category Initialization
 *
 */
function isCornerstoneInitialized(): boolean {
  return csRenderInitialized;
}

function resetInitialization(): void {
  initialWebGLWait = undefined;
  csRenderInitialized = false;
  warnedStrictZSpacing = false;
}

/** The 5.x name of `rendering.strictSliceSpacing` is reported once. */
let warnedStrictZSpacing = false;

/**
 * Gives a configuration with the 5.x key
 * `rendering.strictZSpacingForVolumeViewport` under its 6.0 name
 * `rendering.strictSliceSpacing`, for `init` to merge with the defaults and
 * for `setConfiguration` to keep. When both keys are given, the new one
 * wins, also when it is false; a key whose value is undefined is not given.
 * The first 5.x key logs a warning that names the new key, once per
 * initialization. The configuration that the caller passed is not changed.
 */
function normalizeConfiguration(
  configuration: Cornerstone3DConfig
): Cornerstone3DConfig {
  const rendering = configuration?.rendering;

  if (!rendering || !('strictZSpacingForVolumeViewport' in rendering)) {
    return configuration;
  }

  const { strictZSpacingForVolumeViewport, ...renamed } = rendering;

  if (strictZSpacingForVolumeViewport !== undefined && !warnedStrictZSpacing) {
    warnedStrictZSpacing = true;
    log.warn(
      'rendering.strictZSpacingForVolumeViewport is now rendering.strictSliceSpacing. The 5.x name still works in init and setConfiguration, but getConfiguration() holds only the new one, which wins when both are given.'
    );
  }

  if (renamed.strictSliceSpacing === undefined) {
    renamed.strictSliceSpacing = strictZSpacingForVolumeViewport;
  }

  return { ...configuration, rendering: renamed };
}

/**
 * This function returns a copy of the config object. This is used to prevent the
 * config object from being modified by other parts of the program.
 * @returns A copy of the config object.
 */
function getConfiguration(): Cornerstone3DConfig {
  // return a copy
  // return JSON.parse(JSON.stringify(config));
  return config;
}

function setConfiguration(c: Cornerstone3DConfig) {
  validateTextureMode(c.rendering?.planar?.textureMode);
  config = normalizeConfiguration(c);
  _updateRenderingPipelinesForAllViewports();
}

/**
 * Update rendering pipelines for all viewports in all rendering engines.
 * Viewport families that do not support a live pipeline swap simply omit the
 * hook.
 * @param shouldUpdate - when given, only the viewports it accepts are updated
 * @returns {void}
 * @category Initialization
 */
function _updateRenderingPipelinesForAllViewports(
  shouldUpdate?: (viewport: { type: string }) => boolean,
  renderingEngineId?: string
): void {
  getRenderingEngines().forEach((engine) => {
    if (
      (renderingEngineId !== undefined && engine.id !== renderingEngineId) ||
      engine.hasBeenDestroyed
    )
      return;
    engine.getViewports().forEach((viewport) => {
      if (shouldUpdate && !shouldUpdate(viewport)) {
        return;
      }

      viewport.updateRenderingPipeline?.();
    });
  });
}

function getWebWorkerManager() {
  if (!webWorkerManager) {
    webWorkerManager = new CentralizedWebWorkerManager();
  }

  return webWorkerManager;
}

/**
 * The lossy downsampling that the viewer may use, with the defaults filled in.
 * See `rendering.lossyDownsampling` of the configuration.
 */
function getLossyDownsampling(): Required<LossyDownsampling> {
  return {
    ...(defaultConfig.rendering
      .lossyDownsampling as Required<LossyDownsampling>),
    ...config.rendering?.lossyDownsampling,
  };
}

/**
 * Turns kinds of lossy downsampling on or off. A kind that `change` omits keeps
 * its value. Each viewport that draws a volume then chooses its texture
 * again.
 */
function setLossyDownsampling(change: LossyDownsampling): void {
  config.rendering = {
    ...config.rendering,
    lossyDownsampling: { ...getLossyDownsampling(), ...change },
  };
  triggerEvent(eventTarget, Events.VOLUME_TEXTURE_LIMITS_CHANGED);
}

async function peerImport(moduleId: string) {
  return config.peerImport(moduleId);
}

export {
  init,
  isWebGLUnavailable,
  isCornerstoneInitialized,
  setPreferSizeOverAccuracy,
  getRenderBackend,
  setRenderBackend,
  validateTextureMode,
  setTextureMode,
  retryGpu,
  recordVolumeTextureFailure,
  recordLostContext,
  clearLostContext,
  hasLostContext,
  recordFailedDraw,
  clearFailedDraw,
  hasFailedDraw,
  hasVolumeTextureFailed,
  getEffectiveRenderBackend,
  resolveAutoRenderBackend,
  getConfiguration,
  setConfiguration,
  getLossyDownsampling,
  setLossyDownsampling,
  getWebWorkerManager,
  canRenderFloatTextures,
  peerImport,
  resetInitialization,
  getCanUseNorm16Texture,
};
