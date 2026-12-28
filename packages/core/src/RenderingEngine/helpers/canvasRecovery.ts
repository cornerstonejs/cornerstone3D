/**
 * The onscreen 2D canvas and its cached image and labelmap layers can come
 * back in any order. Redraw a viewport as its layers recover. A layer
 * keeps only the scheduling state, which releases the viewport at teardown.
 */
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

// Older 2D canvas implementations only expose the restore event.
export function isCanvasContextLost(context: Context): boolean {
  return (
    (
      context as Context & { isContextLost?: () => boolean }
    ).isContextLost?.() ?? false
  );
}

type Output = { schedule?: () => void; incomplete: boolean };
type Canvas = HTMLCanvasElement | OffscreenCanvas;

const outputs = new WeakMap<Canvas, Output>();

function onRestored(this: Canvas): void {
  outputs.get(this)?.schedule?.();
}

export function watchCanvas(
  canvas: HTMLCanvasElement,
  render: () => void
): () => void {
  let frame: number | undefined;
  const output: Output = {
    incomplete: false,
    schedule() {
      if (frame === undefined) {
        frame = requestAnimationFrame(() => {
          frame = undefined;
          if (outputs.get(canvas) === output) {
            render();
          }
        });
      }
    },
  };

  outputs.set(canvas, output);
  canvas.addEventListener('contextrestored', onRestored);
  return () => {
    output.schedule = undefined;
    if (outputs.get(canvas) === output) {
      canvas.removeEventListener('contextrestored', onRestored);
      outputs.delete(canvas);
    }
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
    }
  };
}

export function beginCanvasFrame(canvas: HTMLCanvasElement): void {
  const output = outputs.get(canvas);
  if (output) {
    output.incomplete = false;
  }
}

export function canvasFrameReady(context: CanvasRenderingContext2D): boolean {
  return (
    !isCanvasContextLost(context) && !outputs.get(context.canvas)?.incomplete
  );
}

export function canDrawLayer(
  layer: Context,
  canvas: HTMLCanvasElement
): boolean {
  const output = outputs.get(canvas);
  // Some browsers first detect the loss *during* drawImage. Observe every
  // cached layer from its first use, including when it currently looks valid.
  if (output && outputs.get(layer.canvas) !== output) {
    outputs.set(layer.canvas, output);
    layer.canvas.addEventListener('contextrestored', onRestored);
  }
  if (isCanvasContextLost(layer)) {
    if (output) {
      output.incomplete = true;
    }
    return false;
  }
  return true;
}
