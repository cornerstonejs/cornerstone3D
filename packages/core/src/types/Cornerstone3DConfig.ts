import type { RenderingEngineModeType } from '../types';
import type { RenderBackendValue, VoxelManagerEnum } from '../enums';

/** Which lossy downsampling the viewer may use. See `rendering.lossyDownsampling`. */
interface LossyDownsampling {
  final?: boolean;
  interactive?: boolean;
  interleavedLoading?: boolean;
}

/** The variable parts of a built-in text, by name. */
type TranslationValues = Record<string, string | number>;

/**
 * Gives the text to show for a built-in text. See `translate` of the
 * configuration.
 */
type TranslateFunction = (
  key: string,
  defaultText: string,
  values?: TranslationValues
) => string | undefined;

interface Cornerstone3DConfig {
  /**
   * Whether the device is mobile or not.
   */
  isMobile?: boolean;

  /**
   * When true, viewports do not show the built-in fidelity indicator. For an
   * application that shows its own indicator, for example OHIF. Dangerous:
   * without such an indicator the user sees lossy pixels with no disclosure
   * (FIDELITY-CONF-4).
   */
  dangerouslyDisableFidelityIndicator?: boolean;

  rendering?: {
    // vtk.js supports 8bit integer textures and 32bit float textures.
    // However, if the client has norm16 textures (it can be seen by visiting
    // the webGl report at https://webglreport.com/?v=2), vtk will be default
    // to use it to improve memory usage. However, if the client don't have
    // it still another level of optimization can happen by setting the
    // preferSizeOverAccuracy since it will reduce the size of the texture to half
    // float at the cost of accuracy in rendering. This is a tradeoff that the
    // client can decide.
    //
    // Read more in the following Pull Request:
    // 1. HalfFloat: https://github.com/Kitware/vtk-js/pull/2046
    // 2. Norm16: https://github.com/Kitware/vtk-js/pull/2058
    //
    // Applies to the legacy volume-actor pipeline; GenericViewport render
    // paths resolve texture formats through the probed capability profile
    // (see utilities/renderingCapabilities) and do not consult this flag.
    preferSizeOverAccuracy?: boolean;
    /**
     * Forces CPU rendering for legacy viewports.
     * @deprecated For GenericViewport-based viewports use
     * `renderBackend: 'cpu'` instead. This flag remains the control for
     * legacy viewports and is still honored by the 'auto' backend
     * resolution.
     */
    useCPURendering?: boolean;
    /**
     * Use the legacy camera field of view calculation method which uses bounds
     * to calculate the field of view. When false (default), uses the image dimensions
     * directly for more accurate full-screen display.
     */
    useLegacyCameraFOV?: boolean;
    /**
     * flag to control whether to use fallback behavior for z-spacing calculation in
     * volume viewports when the necessary metadata is missing. If enabled,
     * we will fall back to using slice thickness or a default value of 1 to render
     * the volume viewport when z-spacing cannot be calculated from images
     * This can help improve the usability and robustness of the visualization
     * in scenarios where the metadata is incomplete or missing, but
     * it might be wrong assumption in certain scenarios.
     */
    strictZSpacingForVolumeViewport?: boolean;

    /**
     * EXPERIMENTAL, and off by default. Which measure gives the distance
     * between two adjacent slices of a volume viewport.
     *
     * - `'l2'` - the default and the historic behaviour.
     *   `getSpacingInNormalDirection` gives the L2 length of the projected
     *   spacing vector, `sqrt( Σᵢ (n · aᵢ · sᵢ)² )`.
     * - `'l1'` - `getVoxelThicknessAlongNormal` gives the L1 length,
     *   `Σᵢ |n · aᵢ| · sᵢ`, which is how far one voxel reaches along the
     *   normal.
     *
     * The two measures are equal when the normal is parallel to a voxel axis,
     * so an acquisition-orientation view behaves the same either way. The L2
     * value is the smaller one for an oblique normal, so the viewport steps
     * less than the width of one voxel, and two adjacent oblique slices show
     * some of the same voxels. A brush fill on an oblique plane then appears
     * on the next slice and on the previous slice.
     *
     * See https://github.com/cornerstonejs/cornerstone3D/issues/2912.
     */
    sliceStepMeasure?: 'l1' | 'l2';

    /**
     * The rendering engine mode to use.
     * 'contextPool' is the a rendering engine that uses sequential rendering, pararllization and has enhanced support/performance for multi-monitor and high resolution displays.
     * 'tiled' is a rendering engine that uses tiled rendering.
     */
    renderingEngineMode?: RenderingEngineModeType;

    /**
     * The number of WebGL contexts to create. This is used for parallel rendering.
     * The default value is 7, which is suitable for mobile/desktop.
     */
    webGlContextCount?: number;
    planar?: {
      /**
       * The render backend preference for planar GenericViewports: 'gpu',
       * 'cpu', or any backend registered via `registerRenderBackend()` pin
       * the backend, 'auto' (default) resolves it from the capability
       * detection performed at init() and the deprecated useCPURendering
       * flag. Per-display-set `renderBackend` mount options override this
       * value; use setRenderBackend() to change it at runtime with a live
       * render-path swap. Legacy viewports (StackViewport et al.) keep
       * reading `useCPURendering` and are not governed by this flag.
       */
      renderBackend?: RenderBackendValue;
      cpuVolume?: {
        /**
         * When true, LINEAR CPU volume slices are sampled into a viewport-sized
         * image even when an orthogonal source slice could be reused. This
         * improves GPU parity for reconstructed planes. Set to false to keep
         * the source-slice shortcut.
         */
        useViewportSamplingForLinear?: boolean;
        /**
         * Minimum delay between CPU volume re-renders triggered by
         * progressive IMAGE_VOLUME_MODIFIED updates. Defaults to 50ms.
         * A value of 0 disables throttling and preserves immediate rendering
         * on every update.
         */
        volumeModifiedThrottleMs?: number;
      };
    };
    volumeRendering?: {
      /** Multiplier for the calculated sample distance */
      sampleDistanceMultiplier?: number;
      /**
       * The frame rate that a legacy VolumeViewport3D aims for during a drag
       * (rotate, pan, zoom, crop). The viewport lowers the ray steps, then the
       * render resolution, to reach it. Clamped to 1–60; default 20
       * (`VOLUME_3D_DEFAULT_TARGET_FPS`). `setVolume3DTargetFps` overrides it
       * for one viewport. A change takes effect at the next drag.
       */
      interactiveTargetFps?: number;
    };
    /**
     * The work that one render does to fill the dirty slices of a reduced
     * volume texture. The render stops after `maxSlicesPerRender` slices that
     * hold data, or when `maxMillisecondsPerRender` has passed after at least
     * one slice. It then requests another render for the slices that remain.
     * The defaults are 16 slices and 8 ms. A value below 1 slice counts as 1.
     */
    reducedTextureFill?: {
      maxSlicesPerRender?: number;
      maxMillisecondsPerRender?: number;
    };
    /**
     * Which lossy downsampling the viewer may use. Each kind shows pixels that
     * differ from the source data, so an application turns on a kind only
     * when it also shows a fidelity indication.
     *
     * - `final` reduces a volume texture that exceeds the active GPU settings
     *   (see `setGpuSettingsPreset`), so the image stays reduced after all of
     *   the data loads. Off by default: a volume then gets a full-resolution
     *   texture whatever its size, as before the GPU settings existed.
     * - `interactive` lowers the detail while the user interacts, for example
     *   a larger sample distance during a 3D rotation. The full detail
     *   returns when the interaction ends. On by default.
     * - `interleavedLoading` fills the frames that have not loaded yet with
     *   copies of the nearby loaded frames, so the whole volume shows early.
     *   Each frame becomes exact when its own data loads. On by default.
     *
     * Read the merged value with `getLossyDownsampling`. A change applies to
     * the next texture that a viewport provisions and to the next load.
     */
    lossyDownsampling?: LossyDownsampling;
    /**
     * The settings of the `auto` GPU settings preset. A named preset ignores
     * them. Each size is in GPU bytes of the page and must be at least 128 MB.
     *
     * - `hardMemoryBytes` is a hard memory limit, used as it is. It wins over
     *   a limit that the user sets (see `setGpuMemoryLimit`).
     * - `startMemoryBytes` is the initial memory limit, which applies while
     *   the user has set none. With neither, `auto` starts from the class of
     *   the device: 1 GB for a phone or a tablet, 2 GB for any other GPU, and
     *   0.5 GB when the probed texture edge is below 2048.
     * - `maxTextureEdge` caps the texture edge of `auto`, and the edge that the
     *   startup probe tests. The probe never tests above 2048. When the test
     *   at 2048 passes, `auto` uses `MAX_3D_TEXTURE_SIZE` of the device, or
     *   this value when it is smaller.
     *
     * An application maps its own settings to these values. Nothing raises or
     * lowers the limit by itself.
     */
    autoGpuSettings?: {
      hardMemoryBytes?: number;
      startMemoryBytes?: number;
      maxTextureEdge?: number;
    };
    /**
     * When true, legacy viewport types (STACK, ORTHOGRAPHIC, VIDEO, ECG,
     * WHOLE_SLIDE) are internally backed by GenericViewport implementations
     * through legacy compatibility adapters at viewport creation time.
     */
    useGenericViewport?: boolean;
  };

  /**
   * Core configuration for the labelmap images that core itself creates. This
   * is not the segmentation configuration of cstools: `overwriteMode` and the
   * rest of `SegmentationConfig` in `packages/tools/src/config.ts` describe
   * display and editing behaviour, which cstools owns. A setting here describes
   * how core allocates an image, so it stays beside the loader that reads it,
   * which cstools cannot do - core cannot import cstools.
   */
  segmentation?: {
    /**
     * The voxel representation labelmap images are created with, for callers
     * that do not ask for one (see `createAndCacheDerivedLabelmapImage(s)`).
     *
     * `'Volume'` (default) gives every labelmap a full frame buffer - one byte
     * per pixel per slice, segmented or not. `'RLE'` stores each frame as runs
     * instead, which on a large multi-segment SEG (a whole-body AI
     * segmentation, say) is a fraction of the memory, and answers per-row
     * questions ("is segment N on this slice?") from the runs rather than a
     * whole-frame scan. Hosts that read labelmap pixels directly should opt in
     * knowingly: an RLE frame's `getScalarData()` is a fresh expansion, not the
     * writable buffer, so in-place writes to it are discarded
     * (`getWritableScalarData()` returns undefined for such a frame).
     *
     * Accepts the bare string as well as the enum member, so this can come
     * straight from a host's JSON/deployment configuration. The value is
     * matched exactly; anything else warns and falls back to `'Volume'` rather
     * than being silently ignored (see
     * `getDefaultLabelmapVoxelRepresentation`).
     */
    labelmapVoxelRepresentation?: VoxelManagerEnum | `${VoxelManagerEnum}`;
  };

  debug: {
    /**
     * Wether or not to show the stats overlay for debugging purposes, stats include:
     * - FPS Frames rendered in the last second. The higher the number the better.
     * - MS Milliseconds needed to render a frame. The lower the number the better.
     * - MB MBytes of allocated memory. (Run Chrome with --enable-precise-memory-info)
     */
    statsOverlay?: boolean;
    /**
     * When true, the fidelity indicator also shows the verbose text badge
     * (top-left) beside the fidelity text label (top-right).
     * When false/unset (default), only the text label is shown.
     */
    fidelityIndicatorDebug?: boolean;
  };

  /**
   * This function returns an imported module for the given module id.
   * It allows replacing broken packing system imports with external importers
   * that perform lazy imports.
   */
  // eslint-disable-next-line
  peerImport?: (moduleId: string) => Promise<any>;

  /**
   * Translates the texts that Cornerstone shows to the user, for example the
   * labels of the measurements and the fidelity indicator. Cornerstone tools
   * uses this hook too. Without it, every text is in English.
   *
   * - `key` identifies the text, for example `measurement.area`.
   * - `defaultText` is the complete English text.
   * - `values` holds the variable parts of the text, for example
   *   `{ percent: 42 }` for `42% of data arrived.`
   *
   * An error or a blank result shows `defaultText`. Cornerstone calls the hook each time
   * that it draws a text, so keep it fast, and render the viewports after a
   * change of the language.
   */
  translate?: TranslateFunction;
}

export type {
  Cornerstone3DConfig as default,
  LossyDownsampling,
  TranslateFunction,
  TranslationValues,
};
