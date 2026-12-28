import {
  beginCanvasFrame,
  canvasFrameReady,
  watchCanvas,
} from '../src/RenderingEngine/helpers/canvasRecovery';
import {
  composeCanvasLabelmapLayer,
  drawCanvasLabelmapLayer,
  findLabelBounds,
  resetCanvasLabelmapComposition,
} from '../src/RenderingEngine/CanvasActor/canvasLabelmapLayer';

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];

/**
 * The layer of a labelmap that fills a canvas of the given size with one
 * colour, its pixels on the pixels of the canvas.
 */
function filledLayer(width, height, color) {
  const labels = new Uint8Array(width * height).fill(1);

  return drawCanvasLabelmapLayer(
    {
      labels,
      width,
      height,
      labelBounds: findLabelBounds(labels, width, height),
      getColor: (label) => (label ? color : [0, 0, 0, 0]),
      outline: { use: false, thickness: [1], opacity: 1 },
      outlineAtImageEdges: false,
    },
    new DOMMatrix(),
    width,
    height
  );
}

/** A canvas element of the given size with its 2D context. */
function createCanvas(width, height) {
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  return { canvas, context: canvas.getContext('2d') };
}

/** The RGBA bytes of one pixel of a context. */
function pixelOf(context, x, y) {
  return Array.from(context.getImageData(x, y, 1, 1).data);
}

describe('The labelmap layers of a canvas -- ', () => {
  it('samples the higher voxel at a pixel centered on a label boundary', () => {
    // The middle pixel of a 49px canvas falls exactly between four voxels.
    // Its inverse scale rounds down, just as on an 809px phone viewport.
    const labels = new Uint8Array([1, 1, 1, 2]);
    const size = 49;
    // The border reaches past the image, forcing the general sampler.
    // Without a border this goes through the optimized row sampler.
    for (const use of [false, true]) {
      const layer = drawCanvasLabelmapLayer(
        {
          labels,
          width: 2,
          height: 2,
          labelBounds: findLabelBounds(labels, 2, 2),
          getColor: (label) => (label === 2 ? GREEN : RED),
          outline: { use, thickness: [1], opacity: 1 },
          outlineAtImageEdges: false,
        },
        new DOMMatrix().scale(size / 2),
        size,
        size
      );
      const context = layer.canvas.getContext('2d');

      expect(pixelOf(context, 24, 24)).toEqual(GREEN);
      expect(pixelOf(context, 23, 24)).toEqual(RED);
      expect(pixelOf(context, 24, 23)).toEqual(RED);
    }
  });

  it('excludes a pixel centered on the far image edge after resize', () => {
    // A 176 × 137 CSS pane at DPR 3 centers a 411px image at x = 58.5.
    // One rounding error in the scale can put pixel 469 inside the image.
    const size = 128;
    const labels = new Uint8Array(size * size).fill(1);
    const source = {
      labels,
      width: size,
      height: size,
      labelBounds: findLabelBounds(labels, size, size),
      getColor: () => RED,
      outline: { use: true, thickness: [1], opacity: 1, smoothEdges: true },
      outlineAtImageEdges: false,
    };
    const scale = 411 / size;
    for (const vertical of [false, true]) {
      for (const [span, inside] of [
        [411.00000000000006, false],
        [411.000001, true],
      ]) {
        const transform = vertical
          ? new DOMMatrix([scale, 0, 0, span / size, 0, 58.5])
          : new DOMMatrix([span / size, 0, 0, scale, 58.5, 0]);
        const layer = drawCanvasLabelmapLayer(
          source,
          transform,
          vertical ? 411 : 528,
          vertical ? 528 : 411
        );
        const context = layer.canvas.getContext('2d');
        const pixel = (index) =>
          vertical
            ? pixelOf(context, 200, index)
            : pixelOf(context, index, 200);

        expect(pixel(58)).toEqual(RED);
        expect(pixel(468)).toEqual(RED);
        expect(pixel(469)).toEqual(inside ? RED : [0, 0, 0, 0]);
      }
    }
  });

  it('resolves a label boundary after centering at fractional device scale', () => {
    // Android at DPR 2.625. The resized image spans 360px. Pixel 118
    // falls on the boundary between labels 1 and 2 when centered at x=51.
    const size = 128;
    const labels = Uint8Array.from({ length: size * size }, (_, index) =>
      index % size < 24 ? 1 : 2
    );
    const scale = 360 / size;
    for (const use of [false, true]) {
      for (const [offset, color] of [
        [51.000000000000014, GREEN],
        [51.000001, RED],
      ]) {
        const layer = drawCanvasLabelmapLayer(
          {
            labels,
            width: size,
            height: size,
            labelBounds: findLabelBounds(labels, size, size),
            getColor: (label) => (label === 2 ? GREEN : RED),
            outline: { use, thickness: [1, 1], opacity: 1, smoothEdges: true },
            outlineAtImageEdges: false,
          },
          new DOMMatrix([scale, 0, 0, scale, offset, 0]),
          462,
          360
        );
        const context = layer.canvas.getContext('2d');
        expect(pixelOf(context, 117, 163)).toEqual(RED);
        expect(pixelOf(context, 118, 163)).toEqual(color);
        expect(pixelOf(context, 119, 163)).toEqual(GREEN);
      }
    }
  });

  for (const [name, resize] of [
    ['width', (canvas) => (canvas.width = 6)],
    ['height', (canvas) => (canvas.height = 6)],
  ]) {
    it(`composes the first layer after a change of the ${name} of the canvas alone, without the layer of the size before`, function () {
      const { canvas, context } = createCanvas(8, 4);

      composeCanvasLabelmapLayer(context, filledLayer(8, 4, RED), 1);

      expect(pixelOf(context, 1, 1)).toEqual(RED);

      resize(canvas);
      composeCanvasLabelmapLayer(
        context,
        filledLayer(canvas.width, canvas.height, GREEN),
        1
      );

      expect(pixelOf(context, 1, 1)).toEqual(GREEN);
    });
  }

  it('draws a layer where the browser has no OffscreenCanvas', function () {
    const offscreenCanvas = window.OffscreenCanvas;
    const { context } = createCanvas(8, 4);
    let layer;
    let error;

    window.OffscreenCanvas = undefined;

    try {
      layer = filledLayer(8, 4, GREEN);
    } catch (thrown) {
      error = thrown;
    } finally {
      window.OffscreenCanvas = offscreenCanvas;
    }

    expect(error).toBeUndefined();
    expect(layer.canvas.width).toBe(8);
    expect(layer.canvas.height).toBe(4);

    composeCanvasLabelmapLayer(context, layer, 1);

    expect(pixelOf(context, 1, 1)).toEqual(GREEN);
  });
});

describe('Canvas labelmap recovery', () => {
  const nextFrame = () =>
    new Promise((resolve) => requestAnimationFrame(resolve));

  it('repaints the cached layer if its loss is only reported after the visible canvas recovers', async () => {
    const { canvas, context } = createCanvas(8, 4);
    const mask = filledLayer(8, 4, RED);
    const draw = () => {
      resetCanvasLabelmapComposition(canvas);
      beginCanvasFrame(canvas);
      composeCanvasLabelmapLayer(context, mask, 1);
    };
    const stop = watchCanvas(canvas, draw);
    try {
      draw();
      expect(pixelOf(context, 2, 2)).toEqual(RED);
      canvas.width = 8;
      mask.canvas.width = 8;
      canvas.dispatchEvent(new Event('contextrestored'));
      await nextFrame();
      mask.canvas.dispatchEvent(new Event('contextrestored'));
      await nextFrame();
      expect(pixelOf(context, 2, 2)).toEqual(RED);
      expect(canvasFrameReady(context)).toBe(true);

      mask.canvas.dispatchEvent(new Event('contextrestored'));
      stop();
      canvas.width = 8;
      canvas.dispatchEvent(new Event('contextrestored'));
      await nextFrame();
      expect(pixelOf(context, 2, 2)).toEqual([0, 0, 0, 0]);
    } finally {
      stop();
    }
  });

  it('withholds an incomplete frame and coalesces layer restores into one redraw', async () => {
    const { canvas, context } = createCanvas(8, 4);
    const mask = filledLayer(8, 4, GREEN);
    const layerContext = mask.canvas.getContext('2d');
    let frames = 0;
    const stop = watchCanvas(canvas, () => {
      frames++;
      beginCanvasFrame(canvas);
      composeCanvasLabelmapLayer(context, mask, 1);
    });
    try {
      Object.defineProperty(layerContext, 'isContextLost', {
        configurable: true,
        value: () => true,
      });
      beginCanvasFrame(canvas);
      composeCanvasLabelmapLayer(context, mask, 1);
      expect(canvasFrameReady(context)).toBe(false);
      delete layerContext.isContextLost;
      mask.canvas.dispatchEvent(new Event('contextrestored'));
      canvas.dispatchEvent(new Event('contextrestored'));
      await nextFrame();
      expect(frames).toBe(1);
      expect(canvasFrameReady(context)).toBe(true);
      expect(pixelOf(context, 2, 2)).toEqual(GREEN);
    } finally {
      stop();
    }
  });
});
