// Shared BaseViewport (PLANAR) test-harness setup, generalizing the
// setup flow proven in tests/vitest-browser/genericStackApi.browser.test.ts
// to all four planar render modes.

import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  Enums,
  getRenderingEngine,
  imageLoader as csImageLoader,
  init,
  RenderingEngine,
  resetGpuSettingsPreset,
  setGpuSettingsPreset,
  setLossyDownsampling,
  utilities,
  volumeLoader,
  type PlanarViewport,
  displaySetRegistry,
} from '@cornerstonejs/core';
import {
  registerFakeImageStack,
  type FakeStackOptions,
} from './fakeImageStack';

const { Events, OrientationAxis, RenderBackends, ViewportType } = Enums;

// vtkCpuSlice is the default path of a plain volume slice: slice first
// is on, the CPU cuts the slice and the GPU draws it. vtkGpuVolumeSlice turns
// slice first off for its display set, so the slice comes from the volume
// texture. vtkGpuVolumeSliceFrames is vtkGpuVolumeSlice with final downsampling on
// and the `low` preset, so the reduced volume draws the acquired frames in
// the acquisition plane. It needs a stack larger than the edge of `low` (256).
export type HarnessRenderMode =
  | 'vtkFrame'
  | 'vtkCpuSlice'
  | 'vtkGpuVolumeSlice'
  | 'vtkGpuVolumeSliceFrames'
  | 'canvasFrame'
  | 'canvasCpuSlice';

export interface CreatePlanarViewportOptions {
  renderMode?: HarnessRenderMode;
  /**
   * The orientation of the viewport options and of the mount. A planar mount
   * has no mode: the orientation chooses. Without one, a frame render mode
   * takes ACQUISITION, which draws the images of the stack, and a
   * volume-backed render mode takes AXIAL, which draws a cut of their volume.
   */
  orientation?: Enums.OrientationAxis;
  width?: number;
  height?: number;
  stack?: FakeStackOptions;
  viewportId?: string;
  renderingEngineId?: string;
  displaySetId?: string;
  /** The background colour of the viewport, RGB from 0 to 1. Default black. */
  background?: [number, number, number];
  /**
   * When true, enable the element but do not register/set display sets. For
   * lifecycle tests that need an enabled-but-empty viewport.
   */
  skipDisplaySets?: boolean;
}

export interface PlanarViewportContext {
  viewport: PlanarViewport;
  element: HTMLDivElement;
  renderingEngine: RenderingEngine;
  imageIds: string[];
  displaySetId: string;
  viewportId: string;
  /** Idempotent: safe to call more than once. */
  cleanup(): void;
}

// Volume-backed render modes (vtkGpuVolumeSlice, canvasCpuSlice) build an IImageVolume
// from the stack's imageIds. The built-in cornerstoneStreamingImageVolumeLoader
// already does exactly what is needed here (load each imageId through the
// registered image loader and derive volume props from per-image metadata),
// so it is reused under a dedicated scheme rather than duplicated.
export const FAKE_VOLUME_LOADER_SCHEME = 'vitestFakePlanarVolume';
let fakeVolumeLoaderRegistered = false;

function ensureFakeVolumeLoaderRegistered(): void {
  if (fakeVolumeLoaderRegistered) {
    return;
  }

  // registerVolumeLoader is a plain scheme->fn assignment; there is no
  // unregister API and nothing in this harness ever removes it, so a
  // one-time guard is safe (unlike the image-loader scheme, nothing calls an
  // equivalent of unregisterAllVolumeLoaders()).
  volumeLoader.registerVolumeLoader(
    FAKE_VOLUME_LOADER_SCHEME,
    cornerstoneStreamingImageVolumeLoader as unknown as Parameters<
      typeof volumeLoader.registerVolumeLoader
    >[1]
  );
  fakeVolumeLoaderRegistered = true;
}

let harnessInstanceCounter = 0;

function nextId(prefix: string): string {
  harnessInstanceCounter += 1;
  return `${prefix}-${harnessInstanceCounter}-${utilities.uuidv4()}`;
}

/**
 * Attaches a once IMAGE_RENDERED listener BEFORE calling render(), resolving
 * on the event. Mirrors the reference test's waitForImageRendered helper.
 */
export function renderAndWait(
  element: HTMLElement,
  viewport: { render(): void }
): Promise<void> {
  return new Promise<void>((resolve) => {
    element.addEventListener(Events.IMAGE_RENDERED, () => resolve(), {
      once: true,
    });
    viewport.render();
  });
}

export async function createPlanarViewport(
  opts: CreatePlanarViewportOptions = {}
): Promise<PlanarViewportContext> {
  const renderMode = opts.renderMode ?? 'vtkFrame';
  const width = opts.width ?? 400;
  const height = opts.height ?? 400;
  const viewportId = opts.viewportId ?? nextId('vitest-planar-viewport');
  const renderingEngineId =
    opts.renderingEngineId ?? nextId('vitest-planar-engine');
  const displaySetId = opts.displaySetId ?? nextId('vitest-planar-displayset');
  const skipDisplaySets = opts.skipDisplaySets ?? false;

  init();

  const drawsAcquiredFrames = renderMode === 'vtkGpuVolumeSliceFrames';
  const drawsVolumeTexture =
    renderMode === 'vtkGpuVolumeSlice' || drawsAcquiredFrames;
  const isVolumeBacked =
    renderMode === 'vtkCpuSlice' ||
    renderMode === 'canvasCpuSlice' ||
    drawsVolumeTexture;
  const isCpu = renderMode === 'canvasFrame' || renderMode === 'canvasCpuSlice';
  const orientation =
    opts.orientation ??
    (isVolumeBacked ? OrientationAxis.AXIAL : OrientationAxis.ACQUISITION);

  if (isVolumeBacked) {
    ensureFakeVolumeLoaderRegistered();
  }

  if (drawsAcquiredFrames) {
    setLossyDownsampling({ final: true });
    setGpuSettingsPreset('low');
  }

  const fakeStack = registerFakeImageStack(opts.stack);
  const { imageIds } = fakeStack;

  const renderingEngine = new RenderingEngine(renderingEngineId);
  const element = document.createElement('div');
  element.dataset.testid = 'planar-harness-viewport';
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  document.body.appendChild(element);

  renderingEngine.enableElement({
    viewportId,
    type: ViewportType.PLANAR,
    element,
    defaultOptions: {
      orientation,
      ...(opts.background ? { background: opts.background } : {}),
    },
  });

  const viewport = renderingEngine.getViewport<PlanarViewport>(viewportId);

  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;

    const engine = getRenderingEngine(renderingEngineId);
    engine?.destroy();
    cache.purgeCache();
    fakeStack.unregister();
    csImageLoader.unregisterAllImageLoaders();
    displaySetRegistry.clear?.();

    if (element.parentNode) {
      element.parentNode.removeChild(element);
    }

    if (drawsAcquiredFrames) {
      setLossyDownsampling({ final: false });
      resetGpuSettingsPreset();
    }
  };

  if (skipDisplaySets) {
    return {
      viewport,
      element,
      renderingEngine,
      imageIds,
      displaySetId,
      viewportId,
      cleanup,
    };
  }

  displaySetRegistry.add(displaySetId, {
    imageIds,
    ...(isVolumeBacked
      ? { volumeId: `${FAKE_VOLUME_LOADER_SCHEME}:${displaySetId}` }
      : {}),
  });

  try {
    await viewport.setDisplaySets({
      displaySetId,
      options: {
        initialImageIdIndex: 0,
        orientation,
        renderBackend: isCpu ? RenderBackends.CPU : RenderBackends.GPU,
        ...(isVolumeBacked && !isCpu
          ? { sliceFirst: !drawsVolumeTexture }
          : {}),
      },
    });

    if (isVolumeBacked) {
      await viewport.ensureVolume();
    }
  } catch (error) {
    cleanup();
    throw error;
  }

  await renderAndWait(element, viewport);

  return {
    viewport,
    element,
    renderingEngine,
    imageIds,
    displaySetId,
    viewportId,
    cleanup,
  };
}
