/**
 * Records each WebGL context the page creates, with the time it was made, so
 * the context loss check can lose the contexts of a rendering engine it just
 * started without reaching into the library. Weak references only: a context
 * that the library drops is not kept alive by this record.
 *
 * It also reports to the page's error record a context that is lost without
 * being asked (the browser's limit of contexts, a GPU reset) and one that
 * could not be made. A loss asked for through `WEBGL_lose_context`, as the
 * page and the library do to give a context back, is not an error. Only a
 * context that the page's own scripts make is watched: one that another
 * script (a browser extension) or a caller that names no script makes is
 * not.
 */
import { errorSourceOf, recordPageError } from './pageErrors';
import { stackFrames } from './shared/reportFormat';

type Recorded = { context: WeakRef<object>; at: number };

const recorded: Recorded[] = [];
const seen = new WeakSet<object>();
/** Contexts whose loss was asked for. */
const asked = new WeakSet<object>();
const patchedExtensions = new WeakSet<object>();
let installed = false;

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
    // Watched only when a frame of the page's own asks, past this wrapper.
    const webgl =
      (type === 'webgl2' || type === 'webgl') &&
      errorSourceOf([stackFrames(new Error())], 1) === 'page';
    let refused = false;
    const onRefusal = () => {
      refused = true;
    };

    if (webgl) {
      this.addEventListener('webglcontextcreationerror', onRefusal);
    }

    const context = original.apply(this, args);

    if (webgl) {
      this.removeEventListener('webglcontextcreationerror', onRefusal);

      if (!context && refused && !caveatTest) {
        recordPageError('context', 'refused');
      }
    }

    if (context && webgl && !seen.has(context as object)) {
      seen.add(context as object);
      recorded.push({
        context: new WeakRef(context as object),
        at: performance.now(),
      });
      watchAskedLoss(context as Context);
      this.addEventListener('webglcontextlost', () => {
        if (!asked.has(context as object)) {
          recordPageError('context', 'lost without being asked');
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
