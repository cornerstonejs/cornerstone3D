import type { RenderingEngineModeType } from '../types';
import type { RenderBackendValue, VoxelManagerEnum } from '../enums';

/** Which lossy downsampling the viewer may use. See `rendering.lossyDownsampling`. */
interface LossyDownsampling {
  final?: boolean;
  interactive?: boolean;
  interleavedLoading?: boolean;
}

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
    // Applies to the legacy volume-actor pipeline; BaseViewport render
    // paths resolve texture formats through the probed capability profile
    // (see utilities/renderingCapabilities) and do not consult this flag.
    preferSizeOverAccuracy?: boolean;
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
     * Which measure gives the distance between two adjacent slices of a
     * volume view, the step of its slice grid (see the volume slice
     * navigation specification).
     *
     * - `'l1'` - the default. `getVoxelThicknessAlongNormal` gives the L1
     *   length, `Σᵢ |n · aᵢ| · sᵢ`, which is how far one voxel reaches along
     *   the normal. A one-step traversal shows each voxel on exactly one
     *   slice, in every orientation.
     * - `'l2'` - the measure of 5.x. `getSpacingInNormalDirection` gives the
     *   L2 length of the projected spacing vector, `sqrt( Σᵢ (n · aᵢ · sᵢ)² )`.
     *   It is shorter than one voxel for an oblique normal, so an oblique view
     *   has more slices and two adjacent slices show some of the same voxels:
     *   a brush fill on one oblique slice shows on the next and the previous
     *   slice (https://github.com/cornerstonejs/cornerstone3D/issues/2912).
     *
     * The two measures are equal when the normal is parallel to a voxel axis,
     * so a view along a volume axis has the same slices either way.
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
       * The render backend preference for planar viewports: 'gpu',
       * 'cpu', or any backend registered via `registerRenderBackend()` pin
       * the backend, 'auto' (default) resolves it from the capability
       * detection performed at init(): the CPU on a device without WebGL.
       * Per-display-set `renderBackend` mount options override this
       * value; use setRenderBackend() to change it at runtime with a live
       * render-path swap.
       */
      renderBackend?: RenderBackendValue;
      /**
       * Slice first: a volume-backed display set of a planar viewport cuts the
       * visible slice on the CPU and draws it as a 2D image, so no 3D texture
       * is made for it. It applies only on the 'gpu' backend, to a cached
       * volume with one value per voxel, and while the slab is thin enough
       * for the CPU. The per-display-set `sliceFirst` option wins over this
       * value. Default true. Use setSliceFirst() to change it at runtime.
       * @experimental
       */
      sliceFirst?: boolean;
      /**
       * The slabs that slice first computes on the CPU and draws as a 2D
       * image, so that no 3D texture is made for them. A slab, from the
       * slab handles of Crosshairs or from any other caller, is computed on
       * the CPU while both bounds hold; a thicker or larger slab mounts the 3D
       * texture of the volume, as every slab did before. A slab that the
       * 3D texture cannot draw exactly on this device (a volume larger than
       * the largest 3D texture, a texture that failed, a texture the GPU
       * settings would reduce, float data on a device that cannot filter
       * float textures) stays on the CPU at any size, and these bounds do not
       * apply with slice first off or with no WebGL.
       *
       * What they trade: a slab on the CPU holds no 3D texture (135 MB for a
       * 512 x 512 x 135 CT, 600 MB for 512 x 512 x 600) and shows its first
       * frame sooner, but on a device with a GPU each frame of it costs more
       * than a frame of the 3D texture (a few ms against about 1.5 ms).
       * Without a GPU (a software rasterizer) the CPU slab is the faster
       * path.
       */
      cpuSlab?: {
        /**
         * The thickest slab computed on the CPU, in mm. Default 10. A slab
         * thicker than this mounts the 3D texture. 0 sends every slab to
         * the 3D texture, as before this setting existed.
         */
        maxThicknessMm?: number;
        /**
         * The most work of one slab computed on the CPU, in voxel samples:
         * the pixels of a slice times the samples through the slab, for the
         * plane of the voxel grid that takes the most (the slab of a thin
         * slice series along its slices takes about three times the samples
         * of the same slab across them). A slab under the thickness bound
         * but over this one mounts the 3D texture. Default 25 000 000,
         * measured: the 10 mm slab of a 512 x 512 x 600 CT of 0.3 mm slices
         * (17 million samples along its slices, 24 to 36 ms of sampling in
         * Chromium on an Apple M2 Ultra; 6.5 million across them, 9 to 13
         * ms) stays on the CPU, and the 10 mm slab of a 1024 x 1024 matrix
         * of 0.5 mm voxels (about 41 million) mounts the 3D texture.
         */
        maxVoxelSamples?: number;
      };
      cpuVolume?: {
        /**
         * When true, LINEAR CPU volume slices are sampled into a viewport-sized
         * image even when an orthogonal source slice could be reused. This
         * improves GPU parity for reconstructed planes. Set to false to keep
         * the source-slice shortcut.
         * @deprecated It has no effect: the CPU volume path samples the slice
         * as the sampled slice path does, and samples an oblique slice on the
         * screen grid at rest.
         */
        useViewportSamplingForLinear?: boolean;
        /**
         * Minimum delay between CPU volume re-renders triggered by
         * IMAGE_VOLUME_MODIFIED updates, from progressive loading or from
         * edits of the voxels. Defaults to 5000 ms. The kept slices are
         * dropped at once on each update, so any other render shows the new
         * voxels. A value of 0 disables throttling and preserves immediate
         * rendering on every update.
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

  debug?: {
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
}

export type { Cornerstone3DConfig as default, LossyDownsampling };
