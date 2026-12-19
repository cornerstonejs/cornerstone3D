/**
 * Records each WebGL context the page creates, with the time it was made, so
 * the context loss check can lose the contexts of a rendering engine it just
 * started without reaching into the library. Weak references only: a context
 * that the library drops is not kept alive by this record.
 *
 * It also reports to the page's error record a context that is lost without
 * being asked (the browser's limit of contexts, a GPU reset) and one that
 * could not be made, with the browser's message. A loss asked for through
 * `WEBGL_lose_context`, as the page and the library do to give a context
 * back, is not an error.
 */
import { recordPageError } from './pageErrors';

type Recorded = { context: WeakRef<object>; at: number };

const recorded: Recorded[] = [];
const seen = new WeakSet<object>();
/** Contexts whose loss was asked for. */
const asked = new WeakSet<object>();
const patchedExtensions = new WeakSet<object>();
let installed = false;
let made = 0;

type LoseContext = { loseContext: () => void };
type Context = { getExtension: (name: string) => unknown };

/** Marks a loss through this context's WEBGL_lose_context as asked for. */
function watchAskedLoss(context: Context): void {
  const getExtension = context.getExtension;

  context.getExtension = function (this: Context, name: string) {
    const extension = getExtension.call(this, name) as LoseContext | null;

    if (
      extension &&
      /^WEBGL_lose_context$/i.test(name) &&
      !patchedExtensions.has(extension)
    ) {
      const loseContext = extension.loseContext;

      patchedExtensions.add(extension);
      extension.loseContext = function () {
        asked.add(context);

        return loseContext.call(this);
      };
    }

    return extension;
  };
}

function wrap(prototype: {
  getContext: (...args: unknown[]) => unknown;
}): void {
  const original = prototype.getContext;

  prototype.getContext = function (this: EventTarget, ...args: unknown[]) {
    const type = args[0];
    // A context asked to fail on a slow GPU is a test whose refusal is an answer.
    const caveatTest = (args[1] as WebGLContextAttributes | undefined)
      ?.failIfMajorPerformanceCaveat;
    const webgl = type === 'webgl2' || type === 'webgl';
    let refusal = '';
    const onRefusal = (event: Event) => {
      refusal = (event as WebGLContextEvent).statusMessage || 'no message';
    };

    if (webgl) {
      this.addEventListener('webglcontextcreationerror', onRefusal);
    }

    const context = original.apply(this, args);

    if (webgl) {
      this.removeEventListener('webglcontextcreationerror', onRefusal);

      if (!context && refusal && !caveatTest) {
        recordPageError(
          'context',
          `${String(type)} context refused: ${refusal}`
        );
      }
    }

    if (context && webgl && !seen.has(context as object)) {
      const number = ++made;

      seen.add(context as object);
      recorded.push({
        context: new WeakRef(context as object),
        at: performance.now(),
      });
      watchAskedLoss(context as Context);
      this.addEventListener('webglcontextlost', (event) => {
        if (!asked.has(context as object)) {
          // The canvas keeps its size; a lost context reports 0 x 0.
          const { width, height } = this as unknown as {
            width: number;
            height: number;
          };

          recordPageError(
            'context',
            `${String(type)} context ${number} (${width} x ${height}) lost without being asked${(event as WebGLContextEvent).statusMessage ? `: ${(event as WebGLContextEvent).statusMessage}` : ''}`
          );
        }
      });
    }

    return context;
  };
}

/** Installs the record once; it must run before any context is made. */
export function installContextSpy(): void {
  if (installed || typeof WeakRef === 'undefined') {
    return;
  }

  installed = true;
  wrap(
    HTMLCanvasElement.prototype as unknown as {
      getContext: (...args: unknown[]) => unknown;
    }
  );

  if (typeof OffscreenCanvas === 'function') {
    wrap(
      OffscreenCanvas.prototype as unknown as {
        getContext: (...args: unknown[]) => unknown;
      }
    );
  }
}

/** The WebGL2 contexts made since a time that are not lost. */
export function liveContextsSince(time: number): WebGL2RenderingContext[] {
  return recorded
    .filter((entry) => entry.at >= time)
    .map((entry) => entry.context.deref())
    .filter(
      (context): context is WebGL2RenderingContext =>
        typeof WebGL2RenderingContext !== 'undefined' &&
        context instanceof WebGL2RenderingContext &&
        !context.isContextLost()
    );
}
