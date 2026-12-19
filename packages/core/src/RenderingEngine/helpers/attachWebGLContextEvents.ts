import { createForwardPass } from '../vtkClasses/createForwardPass';
import eventTarget from '../../eventTarget';
import { Events } from '../../enums';
import triggerEvent from '../../utilities/triggerEvent';
import type { VtkOffscreenMultiRenderWindow } from '../../types';
import { coreLog } from '../../utilities/logger';
import volumeTextureStore from '../../cache/volumeTextureStore';
import { recheckCanvasCopy } from './copyWebGLCanvasToCanvas';
import { clearLostContext, recordLostContext } from '../../init';
import { isWebGLBlocked } from '../../utilities/webglAvailability';
import {
  forgetLostContext,
  reportLostContextNotRestored,
} from '../../utilities/gpuMemoryFailures';

/**
 * Wait for recovery while the document is visible. Afterwards automatic
 * planar viewports on this engine use Canvas until WebGL is restored. A
 * context that is still lost this long after that, while WebGL is available
 * to the site, did not come back.
 */
export const WEBGL_CONTEXT_RESTORE_WAIT_MS = 2000;

const log = coreLog.getLogger('RenderingEngine', 'attachWebGLContextEvents');

/** The parts of a vtk.js OpenGL view node that a context restore uses. */
type OpenGLViewNode = {
  getChildren: () => OpenGLViewNode[];
  removeNode: (child: OpenGLViewNode) => boolean;
};

/** The parts of a vtk.js render pass that a context restore uses. */
type OpenGLRenderPass = {
  isA: (className: string) => boolean;
};

/** The parts of the vtk.js OpenGL render window that a context restore uses. */
type OpenGLRenderWindow = OpenGLViewNode & {
  getCanvas?: () => HTMLCanvasElement | undefined;
  getContext?: () => WebGLRenderingContext | WebGL2RenderingContext | null;
  requestContextRestore?: () => void;
  getInitialized: () => boolean;
  setInitialized: (initialized: boolean) => boolean;
  isDeleted: () => boolean;
  releaseGraphicsResources: () => void;
  getRenderPasses: () => OpenGLRenderPass[];
  setRenderPasses: (passes: OpenGLRenderPass[]) => boolean;
};

/** A texture of the texture store that can drop the storage of a lost context. */
type LostContextTexture = {
  releaseLostContextResources?: (openGLRenderWindow: unknown) => boolean;
};

/** The vtk.js OpenGL render window of an offscreen render window. */
function openGLRenderWindowOf(
  offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow | undefined
): OpenGLRenderWindow | undefined {
  return offscreenMultiRenderWindow?.getOpenGLRenderWindow?.() as unknown as
    | OpenGLRenderWindow
    | undefined;
}

export { default as isWebGLContextLost } from './isWebGLContextLost';

/**
 * Drops every GL object of an offscreen render window after its WebGL context
 * came back, so the next render builds them again in the new context.
 *
 * vtk.js listens on the same canvas and calls its `restoreContext` first, but
 * that runs a render pass with no delegates, so it releases nothing: every
 * handle that vtk.js holds (programs, buffers, textures, framebuffers) still
 * points into the lost context, and no mapper rebuilds, because a stale handle
 * is not zero. This function therefore:
 * - drops the storage of each streaming volume texture that this window holds,
 *   so the next build allocates it again and refills every slice from the
 *   voxels in memory;
 * - releases the shared resources of the window (the shader cache, the shared
 *   colour and opacity textures, the texture units);
 * - removes the view nodes of the renderers, so vtk.js makes new nodes for
 *   every renderer, actor and mapper at the next render, each with no GL
 *   object yet (VBOs, VAOs, the 2D textures of the image mappers);
 * - replaces the forward pass, whose framebuffer belongs to the lost context;
 * - marks the window not initialized, so the next render sets the GL state
 *   again (blending, depth function) and makes a new texture unit manager.
 *
 * The size of the window and of its canvas do not change with a context, and
 * the CPU data (volumes, images, `vtkImageData` of the actors) stays as it
 * is. A window that never drew holds nothing to drop.
 */
export function releaseLostContextResources(
  offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow
): void {
  const openGLRenderWindow = openGLRenderWindowOf(offscreenMultiRenderWindow);

  if (
    !openGLRenderWindow ||
    openGLRenderWindow.isDeleted() ||
    !openGLRenderWindow.getInitialized()
  ) {
    return;
  }

  volumeTextureStore
    .textures<LostContextTexture>()
    .forEach((texture) =>
      texture?.releaseLostContextResources?.(openGLRenderWindow)
    );

  openGLRenderWindow.releaseGraphicsResources();
  [...openGLRenderWindow.getChildren()].forEach((child) =>
    openGLRenderWindow.removeNode(child)
  );
  openGLRenderWindow.setRenderPasses(
    openGLRenderWindow
      .getRenderPasses()
      .map((pass) => (pass.isA('vtkForwardPass') ? createForwardPass() : pass))
  );
  openGLRenderWindow.setInitialized(false);
}

/**
 * Forwards WebGL context lost/restored events from a rendering engine's
 * offscreen canvas to the cornerstone eventTarget as WEBGL_CONTEXT_LOST /
 * WEBGL_CONTEXT_RESTORED.
 *
 * vtk.js prevents the default on the same canvas to allow restoration.
 * On iOS, a window can also ask once for a released slot halfway through
 * the wait. The normal restored event drives resource rebuilding.
 *
 * When the context comes back, the GL objects of the window are dropped
 * (`releaseLostContextResources`) before WEBGL_CONTEXT_RESTORED fires, and
 * then `onContextRestored` runs, so the engine can render again the viewports
 * that draw through this context. A late restore clears the temporary
 * fallback once all affected contexts in this engine are back.
 *
 * A context that does not come back: the browser can give it back while
 * WebGL is available to the site, that is while no wait for WebGL runs
 * (`isWebGLBlocked`). A context whose WebGL handle still says it is lost
 * `WEBGL_CONTEXT_RESTORE_WAIT_MS` after the canvas fallback started, or
 * after a wait for WebGL ended, with WebGL available the whole time, did not
 * come back: a GPU memory failure that its loss reported is reported again
 * with `mustReload: true` (`reportLostContextNotRestored`). A restore after
 * that still rebuilds and draws.
 *
 * @returns a function that removes the listeners
 */
export function attachWebGLContextEvents(
  offscreenMultiRenderWindow: VtkOffscreenMultiRenderWindow,
  renderingEngineId: string,
  contextIndex = 0,
  onContextRestored?: () => void
): () => void {
  const renderWindow = openGLRenderWindowOf(offscreenMultiRenderWindow);
  const canvas = renderWindow?.getCanvas?.();

  if (!canvas) {
    return () => undefined;
  }

  const owner = canvas.ownerDocument ?? globalThis.document;
  let state: 'ready' | 'lost' | 'fallback' | 'restoring' = 'ready';
  let requested = false;
  // This loss was found not to come back.
  let unrestored = false;
  const hidden = () => owner?.visibilityState === 'hidden';
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  let requestTimer: ReturnType<typeof setTimeout> | undefined;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  const stopRestoreTimer = () => {
    clearTimeout(requestTimer);
    clearTimeout(restoreTimer);
    clearTimeout(checkTimer);
    restoreTimer = undefined;
    checkTimer = undefined;
  };

  const waitForRestore = () => {
    if (state !== 'lost' || hidden() || restoreTimer !== undefined) return;
    if (renderWindow.requestContextRestore && !requested) {
      requestTimer = setTimeout(() => {
        if (hidden()) return;
        requested = true;
        renderWindow.requestContextRestore();
      }, WEBGL_CONTEXT_RESTORE_WAIT_MS / 2);
    }
    restoreTimer = setTimeout(() => {
      restoreTimer = undefined;
      if (hidden()) return;
      state = 'fallback';
      recordLostContext(renderingEngineId, retry);
      checkRecovery();
    }, WEBGL_CONTEXT_RESTORE_WAIT_MS);
  };

  // The restore clock pauses while the page is hidden, as the wait above,
  // and while a wait for WebGL runs, when the browser gives no context back.
  const checkRecovery = () => {
    const waiting = () =>
      state === 'fallback' &&
      !unrestored &&
      !hidden() &&
      !isWebGLBlocked() &&
      !renderWindow.isDeleted();
    if (!waiting() || checkTimer !== undefined) return;
    checkTimer = setTimeout(() => {
      checkTimer = undefined;
      // A window without a live GL handle makes a new one at its next draw.
      if (!waiting() || !renderWindow.getContext?.()?.isContextLost?.()) return;
      unrestored = true;
      reportLostContextNotRestored(renderingEngineId, contextIndex);
    }, WEBGL_CONTEXT_RESTORE_WAIT_MS);
  };

  const onLost = () => {
    if (state === 'lost' || state === 'fallback') return;
    state = 'lost';
    requested = false;
    unrestored = false;
    waitForRestore();
    log.warn(
      `CornerstoneRender: WebGL context lost (renderingEngine=${renderingEngineId}, context=${contextIndex})`
    );
    triggerEvent(eventTarget, Events.WEBGL_CONTEXT_LOST, {
      renderingEngineId,
      contextIndex,
    });
  };

  const onRestored = () => {
    if (
      renderWindow.isDeleted() ||
      renderWindow.getContext?.()?.isContextLost?.()
    )
      return;
    stopRestoreTimer();
    if (hidden()) {
      state = 'restoring';
      return;
    }
    releaseLostContextResources(offscreenMultiRenderWindow);
    recheckCanvasCopy(canvas);
    state = 'ready';
    clearLostContext(renderingEngineId, retry);
    forgetLostContext(renderingEngineId, contextIndex);
    triggerEvent(eventTarget, Events.WEBGL_CONTEXT_RESTORED, {
      renderingEngineId,
      contextIndex,
    });
    onContextRestored?.();
  };

  function retry() {
    if (state !== 'fallback' || hidden() || renderWindow.isDeleted()) return;
    const gl = renderWindow.getContext?.();
    if (gl?.isContextLost?.()) {
      renderWindow.requestContextRestore?.();
    } else if (gl) {
      onRestored();
    } else {
      // A window without a live GL handle can recreate it on the next draw.
      state = 'ready';
      clearLostContext(renderingEngineId, retry);
      forgetLostContext(renderingEngineId, contextIndex);
    }
  }

  const onVisibilityChange = () => {
    if (hidden()) stopRestoreTimer();
    else if (state === 'restoring') onRestored();
    else if (state === 'fallback') checkRecovery();
    else waitForRestore();
  };
  const onAvailabilityChanged = (event: Event) => {
    if (!(event as CustomEvent<{ blocked: boolean }>).detail?.blocked)
      checkRecovery();
  };
  owner?.addEventListener('visibilitychange', onVisibilityChange);
  eventTarget.addEventListener(
    Events.WEBGL_AVAILABILITY_CHANGED,
    onAvailabilityChanged
  );
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  return () => {
    stopRestoreTimer();
    owner?.removeEventListener('visibilitychange', onVisibilityChange);
    eventTarget.removeEventListener(
      Events.WEBGL_AVAILABILITY_CHANGED,
      onAvailabilityChanged
    );
    clearLostContext(renderingEngineId, retry);
    forgetLostContext(renderingEngineId, contextIndex);
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
  };
}
