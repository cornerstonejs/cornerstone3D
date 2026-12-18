import { applyNorm16ExtensionGate } from './norm16ExtensionGate';
import { applyFloatLinearExtensionGate } from './floatLinearFilter';
import { padVertexBufferUploads } from './vertexBufferPadding';
import { createForwardPass } from './createForwardPass';
import macro from '@kitware/vtk.js/macros';
import vtkOpenGLRenderWindow from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow';
import vtkStreamingOpenGLViewNodeFactory, {
  registerOverride,
} from './vtkStreamingOpenGLViewNodeFactory';
import {
  CONTEXT_OVERHEAD_BYTES,
  removeGpuMemoryEntry,
  setGpuMemoryEntry,
} from '../../utilities/gpuMemoryLedger';
import { runPendingEdgeSearch } from '../../utilities/gpuSettingsPresets';
import {
  isWebGLBlocked,
  noteContextCreationRefused,
} from '../../utilities/webglAvailability';
import { coreLog } from '../../utilities/logger';
import isIOS from '../../utilities/isIOS';
import { loseContext } from '../../utilities/webglScratch';

const log = coreLog.getLogger(
  'RenderingEngine',
  'vtkStreamingOpenGLRenderWindow'
);

/** A window that the browser refused a context asks again after this time. */
const REFUSED_CONTEXT_RETRY_MS = 1000;

// WebKit can evict a live engine while it still counts the contexts of
// deleted windows. Only retry when a different window has freed a slot.
// Otherwise an overfull page could keep evicting and restoring its windows.
let releasedContexts = 0;

/**
 * True when the browser refused the canvas a context: the canvas exists and
 * gives no WebGL2 context. vtk.js throws on a refused context only, since it
 * wraps any context it gets, so another error leaves this false.
 */
function contextRefused(canvas) {
  if (!canvas) {
    return false;
  }

  try {
    return !canvas.getContext('webgl2');
  } catch {
    return false;
  }
}

/**
 * vtkStreamingOpenGLRenderWindow - A derived class of the core vtkOpenGLRenderWindow class.
 * The main purpose for this class extension is to add in our own node factory, so we can use
 * our extended "streaming" classes for progressive texture loading.
 *
 * Its WebGL context follows the texture probe: when the probe says norm16
 * textures are not usable, the context reports no `EXT_texture_norm16`, so the
 * stock vtk.js image mapper, which turns norm16 on by itself, agrees with the
 * probe (see `norm16ExtensionGate`). In the same way, when the profile says
 * float textures cannot be filtered, the context reports no
 * `OES_texture_float_linear` (see `applyFloatLinearExtensionGate`).
 *
 * @param {*} publicAPI The public API to extend
 * @param {*} model The private model to extend.
 */
function vtkStreamingOpenGLRenderWindow(publicAPI, model) {
  model.classHierarchy.push('vtkStreamingOpenGLRenderWindow');

  const superInitialize = publicAPI.initialize;
  let restoreExtension;
  let lastRelease = releasedContexts;

  if (isIOS()) {
    publicAPI.requestContextRestore = () => {
      if (lastRelease !== releasedContexts && model.context?.isContextLost()) {
        lastRelease = releasedContexts;
        restoreExtension?.restoreContext();
      }
    };
  }

  /**
   * vtk.js creates the WebGL context at the first render, not with the
   * window. The fixed cost of the context counts in the GPU memory ledger
   * from then on, so a pool of contexts that never render books nothing.
   */
  publicAPI.initialize = () => {
    superInitialize();

    if (model.context && !model.rootOpenGLRenderWindow) {
      setGpuMemoryEntry(publicAPI, {
        kind: 'context',
        bytes: CONTEXT_OVERHEAD_BYTES,
      });
    }
  };

  const superGet3DContext = publicAPI.get3DContext;

  /**
   * vtk.js wraps the context in a Proxy, which throws when the browser
   * refuses the context, for example while Chromium blocks WebGL for the site.
   * This returns `null` then, with a warning once for each window, and asks
   * again at most once a second, since each ask tries every WebGL version. It
   * creates no context at all while WebGL waits (see `isWebGLBlocked`), since
   * a new context could extend the block. Any other error is thrown.
   */
  publicAPI.get3DContext = (options) => {
    if (!model.context && isWebGLBlocked()) {
      return null;
    }

    if (
      !model.context &&
      Date.now() - (model.contextRefusedAt ?? -Infinity) <
        REFUSED_CONTEXT_RETRY_MS
    ) {
      return null;
    }

    let statusMessage = '';
    const onCreationError = (event) => {
      statusMessage = event.statusMessage ?? '';
    };

    model.canvas?.addEventListener?.(
      'webglcontextcreationerror',
      onCreationError
    );

    try {
      const context =
        options === undefined
          ? superGet3DContext()
          : superGet3DContext(options);
      if (context && publicAPI.requestContextRestore) {
        // getExtension returns null once the context is lost.
        restoreExtension = context.getExtension('WEBGL_lose_context');
        lastRelease = releasedContexts;
      }
      return applyFloatLinearExtensionGate(
        applyNorm16ExtensionGate(padVertexBufferUploads(context))
      );
    } catch (error) {
      if (!contextRefused(model.canvas)) {
        throw error;
      }

      model.contextRefusedAt = Date.now();

      if (!model.warnedRefusedContext) {
        model.warnedRefusedContext = true;
        log.warn(
          `the browser refused a WebGL context${statusMessage ? ` (${statusMessage})` : ''}; the viewports of this window draw nothing until a context is created`
        );
      }

      /** A render window exists only after a detection that found WebGL. */
      noteContextCreationRefused(statusMessage, true);

      return null;
    } finally {
      model.canvas?.removeEventListener?.(
        'webglcontextcreationerror',
        onCreationError
      );
    }
  };

  /**
   * True when this window can render: it has its context, or it draws into
   * the context of a parent window. Without either, it asks for its context,
   * and it waits when it gets none.
   */
  function ensureContext() {
    if (model.context || model.initialized) {
      return true;
    }

    if (publicAPI.getLastAncestorOfType('vtkOpenGLRenderWindow')) {
      return true;
    }

    const context = publicAPI.get3DContext();

    if (context) {
      model.context = context;
    }

    return Boolean(context);
  }

  const superTraverseAllPasses = publicAPI.traverseAllPasses;

  /**
   * A window with no context skips the render, so vtk.js never draws with a
   * missing context, and the next render asks again. A pending edge search
   * of `auto` runs in this context, not in a new one.
   */
  publicAPI.traverseAllPasses = () => {
    if (!ensureContext()) {
      return;
    }

    if (model.initialized && model.context && !model.rootOpenGLRenderWindow) {
      runPendingEdgeSearch(model.context);
    }

    superTraverseAllPasses();
  };

  const superDelete = publicAPI.delete;

  publicAPI.delete = () => {
    // vtk.js drops its render passes, but a browser can keep this private
    // canvas's context alive until GC. Never release a parent's context.
    const context = !model.rootOpenGLRenderWindow && model.context;
    removeGpuMemoryEntry(publicAPI);
    restoreExtension = undefined;
    superDelete();
    if (context && !context.isContextLost()) {
      loseContext(context);
      releasedContexts++;
    }
  };
}

// ----------------------------------------------------------------------------
// Object factory
// ----------------------------------------------------------------------------

// ----------------------------------------------------------------------------

export function extend(publicAPI, model, initialValues = {}) {
  Object.assign(model, initialValues);

  vtkOpenGLRenderWindow.extend(publicAPI, model, initialValues);

  model.myFactory = vtkStreamingOpenGLViewNodeFactory.newInstance();
  model.renderPasses[0] = createForwardPass();

  registerOverride('vtkRenderWindow', newInstance);

  // Object methods
  vtkStreamingOpenGLRenderWindow(publicAPI, model);
}

// ----------------------------------------------------------------------------

export const newInstance = macro.newInstance(
  extend,
  'vtkStreamingOpenGLRenderWindow'
);

// ----------------------------------------------------------------------------

export default { newInstance, extend };
