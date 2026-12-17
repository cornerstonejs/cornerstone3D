import { drawCanvasLabelmapLayer } from '../src/RenderingEngine/CanvasActor/canvasLabelmapLayer';
import { createSmoothLabelSampler } from '../src/RenderingEngine/CanvasActor/sampleSmoothLabel';

// A small independent rasterizer. It evaluates every covered pixel and
// checks every neighbour, including those just beyond the visible canvas.
function reference(source, transform, width, height) {
  const { a, b, c, d, e, f } = transform;
  const det = a * d - b * c;
  const { labels, outline, outlineAtImageEdges } = source;
  const pad = outline.use ? Math.max(...outline.thickness) : 0;
  const columns = width + pad * 2;
  const grid = [];
  const inside = [];
  const sample = createSmoothLabelSampler(labels, source.width, source.height);
  const expected = new Uint8ClampedArray(4 * width * height);
  for (let y = -pad; y < height + pad; y++) {
    const x0 = -pad + 0.5 - e;
    const y0 = y + 0.5 - f;
    for (let x = -pad; x < width + pad; x++) {
      const u = (d / det) * (x0 + (x + pad)) + (-c / det) * y0;
      const v = (-b / det) * (x0 + (x + pad)) + (a / det) * y0;
      const i = Math.floor(u),
        j = Math.floor(v);
      const hit = i >= 0 && j >= 0 && i < source.width && j < source.height;
      const row = Math.max(0, Math.min(source.height - 1, j));
      const column = Math.max(0, Math.min(source.width - 1, i));
      inside.push(hit);
      grid.push(
        !hit && outlineAtImageEdges
          ? -1
          : hit && outline.smoothEdges
            ? sample(u, v)
            : labels[row * source.width + column]
      );
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y + pad) * columns + x + pad;
      const label = grid[index];
      if (!inside[index] || !label) continue;
      const radius = outline.use
        ? (outline.thickness[label - 1] ?? outline.thickness[0])
        : 0;
      let edge = false;
      for (let j = -radius; j <= radius; j++)
        for (let i = -radius; i <= radius; i++)
          if (grid[index + i + j * columns] !== label) edge = true;
      const rgba = source.getColor(label);
      if (edge)
        rgba[3] = Math.round(
          255 * (outline.opacity[label - 1] ?? outline.opacity[0])
        );
      if (rgba[3]) expected.set(rgba, 4 * (y * width + x));
    }
  }
  return expected;
}

describe('The canvas labelmap raster', () => {
  for (const smoothEdges of [false, true]) {
    it(`matches exhaustive neighbourhoods across repeated draws, smoothing ${smoothEdges}`, () => {
      const width = 23,
        height = 17;
      let layer;
      for (const matrix of [
        [1, 0, 0, 1, 0, 0],
        [1.5, 0, 0, 1.75, -3.25, -3.5],
        [2.625, 0, 0, 2.625, -5.25, -5.25],
        [4, 0, 0, 5.25, -44.5, -58.375],
        [-3.25, 0, 0, -4, 57.5, 62.625],
        [-1.75, 0, 0, -1.5, 34.5, 23.75],
        [0.8, 0, 0, 0.82, -3.2, -3.1],
        [1.5, 0.3, -0.3, 1.5, -4.25, -6],
        [0, 1, -1, 0, 23, 0],
        // Quarter turns with a fully interior crop exercise both swapped
        // strides, the smooth edge cache and fractional sample coordinates.
        [0, -2.25, 1.75, 0, -6.5, 60.25],
        [0, 1.45, -1.9, 0, 42, -5.5],
        [0, 2.5, 1.75, 0, -6.625, -8],
        [1e-10, -1, 1, 1e-10, -3, 32],
      ]) {
        const transform = new DOMMatrix(matrix);
        for (const thickness of [[0], [1], [3, 1, 0], [1, 3, 1]]) {
          for (const outlineAtImageEdges of [false, true]) {
            const w = 37,
              h = 29;
            const labels = Uint16Array.from({ length: w * h }, (_, k) => {
              const x = k % w,
                y = Math.floor(k / w);
              if (x === 14 && y > 4) return 401;
              return y < 7 ? 1 : y < 13 ? 2 : (x * 13 + y * 17) % 4;
            });
            const source = {
              labels,
              width: w,
              height: h,
              labelBounds: [0, 0, w, h],
              outlineAtImageEdges,
              getColor: (label) => [
                label * 17.5,
                254,
                75,
                label === 2 ? 0 : 93,
              ],
              outline: {
                use: !!thickness[0],
                thickness,
                opacity: [0.65, 1, 0],
                smoothEdges,
              },
            };
            layer = drawCanvasLabelmapLayer(
              source,
              transform,
              width,
              height,
              layer
            );
            const expected = reference(source, transform, width, height);
            expect(layer.imageData.data)
              .withContext(
                JSON.stringify({ matrix, thickness, outlineAtImageEdges })
              )
              .toEqual(expected);
          }
        }
      }
      const empty = drawCanvasLabelmapLayer(
        { labelBounds: undefined },
        new DOMMatrix(),
        width,
        height,
        layer
      );
      expect(empty.bounds).toBeUndefined();
      expect(empty.imageData.data.every((value) => value === 0)).toBeTrue();
    });
  }
});
