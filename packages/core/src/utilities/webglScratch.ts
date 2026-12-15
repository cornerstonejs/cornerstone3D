/**
 * Small WebGL2 helpers that the probes, the calibration and the allocation
 * checks share: a context on a canvas of its own, its release, and the read of
 * `OUT_OF_MEMORY`.
 */

/** The most errors that one read takes, so a broken context cannot loop. */
const MAX_ERRORS = 16;

/**
 * Creates a WebGL2 context on a canvas outside the page.
 *
 * @returns the context, or `null` with no DOM, no WebGL2, or a refusal
 */
export function createScratchContext(
  width = 1,
  height = 1
): WebGL2RenderingContext | null {
  if (typeof document === 'undefined') {
    return null;
  }

  try {
    const canvas = document.createElement('canvas');

    canvas.width = width;
    canvas.height = height;

    return canvas.getContext('webgl2');
  } catch {
    return null;
  }
}

/** Loses a context at once, so the page no longer holds it. */
export function loseContext(gl: WebGL2RenderingContext | null): void {
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
}

/**
 * True when an error that waits in the context is `OUT_OF_MEMORY`. It reads
 * every error that waits, because an earlier error can hide `OUT_OF_MEMORY`
 * behind it.
 */
export function hasOutOfMemoryError(gl: WebGL2RenderingContext): boolean {
  let found = false;

  for (let index = 0; index < MAX_ERRORS; index++) {
    const error = gl.getError();

    if (error === gl.NO_ERROR) {
      break;
    }

    found ||= error === gl.OUT_OF_MEMORY;
  }

  return found;
}
