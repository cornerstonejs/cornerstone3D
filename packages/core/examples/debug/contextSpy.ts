/**
 * Records each WebGL context the page creates, with the time it was made, so
 * the context loss check can lose the contexts of a rendering engine it just
 * started without reaching into the library. Weak references only: a context
 * that the library drops is not kept alive by this record.
 */
type Recorded = { context: WeakRef<object>; at: number };

const recorded: Recorded[] = [];
const seen = new WeakSet<object>();
let installed = false;

function wrap(prototype: {
  getContext: (...args: unknown[]) => unknown;
}): void {
  const original = prototype.getContext;

  prototype.getContext = function (this: unknown, ...args: unknown[]) {
    const context = original.apply(this, args);
    const type = args[0];

    if (
      context &&
      (type === 'webgl2' || type === 'webgl') &&
      !seen.has(context as object)
    ) {
      seen.add(context as object);
      recorded.push({
        context: new WeakRef(context as object),
        at: performance.now(),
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
