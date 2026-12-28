import { getPlanarCrop, insideCrop } from '../Viewports/Planar/planarCrop';
import { canDrawLayer, isCanvasContextLost } from '../helpers/canvasRecovery';
import { createCanvas } from '../helpers/getOrCreateCanvas';
import type { PlanarSliceCanvasTransform } from '../Viewports/Planar/planarCpuSliceCanvas';
import { createSmoothLabelSampler } from './sampleSmoothLabel';
import type { CanvasLabelOutline } from './CanvasProperties';

/** A rectangle of canvas pixels. */
type CanvasPixelBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * One labelmap drawn in the pixels of a canvas: the colour of each canvas
 * pixel that shows a segment, with the fill alpha of the segment or, on its
 * outline, the outline opacity.
 */
export type CanvasLabelmapLayer = {
  /** One RGBA per canvas pixel, not premultiplied. */
  imageData: ImageData;
  /**
   * The same pixels on a canvas of their own, for a layer drawn alone: a
   * canvas element where the browser has no `OffscreenCanvas`.
   */
  canvas: OffscreenCanvas | HTMLCanvasElement;
  /** The smallest rectangle that holds every drawn pixel, or undefined. */
  bounds?: CanvasPixelBounds;
};

/**
 * The pixels of a labelmap image that hold a label: the first column and row
 * and one past the last column and row.
 */
export type CanvasLabelBounds = [number, number, number, number];

/** What the drawing of a labelmap layer reads. */
export type CanvasLabelmapSource = {
  /** One label per pixel of the labelmap image, row by row. */
  labels: ArrayLike<number>;
  width: number;
  height: number;
  /** The pixels that hold a label (`findLabelBounds`), undefined for none. */
  labelBounds?: CanvasLabelBounds;
  /** The fill colour of a label: red, green, blue and alpha bytes. */
  getColor: (label: number) => ArrayLike<number>;
  outline: CanvasLabelOutline;
  /**
   * True when the edges of the image are faces of a volume, which get an
   * outline: a neighbour outside the image counts as another label. Else a
   * neighbour outside the image reads the nearest edge pixel.
   */
  outlineAtImageEdges: boolean;
};

type TranslucentLayer = Pick<CanvasLabelmapLayer, 'bounds' | 'imageData'> &
  ({ kind: 'image' } | { kind: 'mask'; canvas: CanvasLabelmapLayer['canvas'] });

/** The translucent images and labelmaps drawn on one canvas in this pass. */
type CanvasLabelmapComposition = {
  layerCount: number;
  image?: TranslucentImage;
  firstLayer?: TranslucentLayer;
  firstAlpha: number;
  /**
   * Five numbers per canvas pixel over the layers so far: the sums of red,
   * green and blue weighted by alpha, the sum of the alphas, and the product
   * of one minus each alpha. Made when a second layer arrives.
   */
  sums?: Float32Array;
  sumsReady: boolean;
};

/** The image immediately below the masks, before it was blended into the view. */
type TranslucentImage = {
  canvas: HTMLCanvasElement;
  pixels: ImageData;
  transform: PlanarSliceCanvasTransform;
  nearest: boolean;
};

/** The pixels whose outline is checked beyond the canvas: at most 255. */
const MAX_OUTLINE_THICKNESS = 255;

const compositions = new WeakMap<object, CanvasLabelmapComposition>();
const actorsWithOutlineAtImageEdges = new WeakSet<object>();

let labelScratch = new Int32Array(0);
let insideScratch = new Uint8Array(0);
let leftScratch = new Uint16Array(0);
let rightScratch = new Uint16Array(0);

/**
 * Sets whether the labelmap of a canvas actor gets an outline at the edges of
 * its image, as the GPU draws a labelmap slice of a volume, whose edges are
 * faces of the volume. Off by default, as for the image of a stack.
 */
export function setOutlineAtImageEdges(actor: object, enabled: boolean): void {
  if (enabled) {
    actorsWithOutlineAtImageEdges.add(actor);
  } else {
    actorsWithOutlineAtImageEdges.delete(actor);
  }
}

/** Whether the labelmap of a canvas actor gets an outline at image edges. */
export function hasOutlineAtImageEdges(actor: object): boolean {
  return actorsWithOutlineAtImageEdges.has(actor);
}

/**
 * Forgets the labelmap layers composed on a canvas. The planar CPU draw step
 * calls it when it clears the canvas for a new render pass, so the first
 * labelmap of the pass composes alone.
 */
export function resetCanvasLabelmapComposition(canvas: object): void {
  const composition = compositions.get(canvas);

  if (!composition) {
    return;
  }

  composition.layerCount = 0;
  composition.image = undefined;
  composition.firstLayer = undefined;
  composition.sumsReady = false;
}

function getOutlineThickness(outline: CanvasLabelOutline, label: number) {
  if (!outline.use) {
    return 0;
  }

  const { thickness } = outline;
  const value = thickness[label - 1] ?? thickness[0] ?? 0;

  return Math.min(MAX_OUTLINE_THICKNESS, Math.max(0, Math.trunc(value)));
}

function getOutlineAlpha(outline: CanvasLabelOutline, label: number): number {
  const { opacity } = outline;
  const value =
    typeof opacity === 'number' ? opacity : (opacity[label - 1] ?? opacity[0]);

  return Math.round(Math.min(Math.max(value ?? 1, 0), 1) * 255);
}

function getMaxOutlineThickness(outline: CanvasLabelOutline): number {
  if (!outline.use) {
    return 0;
  }

  let max = 0;

  for (let index = 0; index < outline.thickness.length; index++) {
    max = Math.max(max, getOutlineThickness(outline, index + 1));
  }

  return max;
}

function ensureScratch(length: number, withDistances: boolean): void {
  if (labelScratch.length < length) {
    labelScratch = new Int32Array(length);
    insideScratch = new Uint8Array(length);
  }

  if (withDistances && leftScratch.length < length) {
    leftScratch = new Uint16Array(length);
    rightScratch = new Uint16Array(length);
  }
}

function createLayer(width: number, height: number): CanvasLabelmapLayer {
  const layer: CanvasLabelmapLayer = {
    imageData: new ImageData(width, height),
    canvas:
      typeof OffscreenCanvas === 'undefined'
        ? Object.assign(document.createElement('canvas'), { width, height })
        : new OffscreenCanvas(width, height),
  };
  // The cached bytes remain valid even when the backing canvas is cleared.
  layer.canvas.addEventListener('contextrestored', () => {
    if (layer.bounds) {
      const { x, y, width, height } = layer.bounds;
      layer.canvas
        .getContext('2d')
        .putImageData(layer.imageData, 0, 0, x, y, width, height);
    }
  });
  return layer;
}

/**
 * The pixels of a labelmap image that hold a label other than 0, or
 * undefined when none does.
 */
export function findLabelBounds(
  labels: ArrayLike<number>,
  width: number,
  height: number
): CanvasLabelBounds | undefined {
  let minColumn = width;
  let maxColumn = -1;
  let minRow = height;
  let maxRow = -1;

  for (let row = 0; row < height; row++) {
    const start = row * width;
    let first = -1;
    let last = -1;

    for (let column = 0; column < width; column++) {
      if (labels[start + column]) {
        first = column;
        break;
      }
    }

    if (first < 0) {
      continue;
    }

    for (let column = width - 1; column >= first; column--) {
      if (labels[start + column]) {
        last = column;
        break;
      }
    }

    minColumn = Math.min(minColumn, first);
    maxColumn = Math.max(maxColumn, last);
    minRow = Math.min(minRow, row);
    maxRow = row;
  }

  return maxRow < 0
    ? undefined
    : [minColumn, minRow, maxColumn + 1, maxRow + 1];
}

/**
 * The canvas pixels [x0, x1) x [y0, y1) that a rectangle of image pixels
 * covers under the transform, clipped to the canvas, or undefined when it
 * covers none.
 */
function getImageCanvasBounds(
  transform: DOMMatrixReadOnly,
  [u0, v0, u1, v1]: CanvasLabelBounds,
  canvasWidth: number,
  canvasHeight: number
): [number, number, number, number] | undefined {
  const { a, b, c, d, e, f } = transform;
  const corners = [
    [u0, v0],
    [u1, v0],
    [u0, v1],
    [u1, v1],
  ];
  const xs = corners.map(([u, v]) => a * u + c * v + e);
  const ys = corners.map(([u, v]) => b * u + d * v + f);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)));
  const x1 = Math.min(canvasWidth, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(canvasHeight, Math.ceil(Math.max(...ys)));

  return x1 > x0 && y1 > y0 ? [x0, x1, y0, y1] : undefined;
}

type SampleAxis = {
  offset: number;
  numerator: number;
  denominator: number;
};

/**
 * Centering an image on the canvas can leave a rounding error in its
 * span (411.00000000000006px) or its origin (51.000000000000014px).
 * For an integer span starting at a pixel edge or center, recover that
 * geometry once per axis. Leave fractional and oblique views unchanged.
 */
function sampleAxis(
  offset: number,
  inverse: number,
  size: number,
  scale?: number
): SampleAxis {
  if (scale !== undefined) {
    const span = scale * size;
    const pixels = Math.round(span);
    const origin = Math.round(offset * 2) / 2;
    const tolerance = Number.EPSILON * Math.abs(span);
    if (
      pixels !== 0 &&
      Math.abs(span - pixels) <= tolerance &&
      Math.abs(offset - origin) <= tolerance
    ) {
      return { offset: origin, numerator: size, denominator: pixels };
    }
    // Also divide last on a partial row. With 161 px over 64 mm,
    // 20.125 / 2.515625 is 8, but multiplying by the reciprocal falls
    // just below 8 and selects the preceding label.
    return { offset, numerator: 1, denominator: scale };
  }
  return { offset, numerator: inverse, denominator: 1 };
}

// Divide last. (404.5 * 64) / 809 is 32, but 404.5 * (64 / 809) rounds
// down. Adding a bias per pixel would change smooth-edge weights.
function sampleCoordinate(axis: SampleAxis, distance: number): number {
  return (axis.numerator * distance) / axis.denominator;
}

// Match cs3dLabel in vtkStreamingOpenGLImageMapper. An exact label boundary
// can fall just short in device coordinates at fractional pixel ratios.
// Keep the original coverage and the unrounded weights of smooth edges.
function labelIndex(position: number, size: number): number {
  if (position < 0 || position >= size) return Math.floor(position);
  const tolerance = Math.max(1e-5, size * 1.1920929e-7);
  return Math.min(size - 1, Math.floor(position + tolerance));
}

/**
 * For axis-aligned images each column has one source coordinate for every
 * row. A quarter turn exchanges the axes and their strides. Evaluate each centre directly, as in the general path, to avoid
 * drift at voxel boundaries on displays with a fractional pixel ratio.
 */
function sampleAligned(
  source: CanvasLabelmapSource,
  left: number,
  top: number,
  xAxis: SampleAxis,
  yAxis: SampleAxis,
  columns: number,
  rows: number,
  smooth: ReturnType<typeof createSmoothLabelSampler> | false | undefined,
  swapped = false
): boolean {
  const { labels } = source;
  const width = swapped ? source.height : source.width;
  const height = swapped ? source.width : source.height;
  const rowStride = swapped ? 1 : source.width;
  const columnStride = swapped ? source.width : 1;
  if (swapped && smooth) {
    const sample = smooth;
    smooth = (x, y) => sample(y, x);
  }
  const startX = left + 0.5 - xAxis.offset;
  const firstY = sampleCoordinate(yAxis, top + 0.5 - yAxis.offset);
  const lastY = sampleCoordinate(yAxis, top + rows - 0.5 - yAxis.offset);

  if (Math.min(firstY, lastY) < 0 || Math.max(firstY, lastY) >= height) {
    return false;
  }

  const nearest = new Int32Array(columns);
  const adjacent = smooth ? new Int32Array(columns) : undefined;
  const coords = smooth ? new Float64Array(columns) : undefined;
  const edges = smooth ? new Int32Array(columns) : undefined;

  for (let x = 0; x < columns; x++) {
    const u = sampleCoordinate(xAxis, startX + x);
    const i = smooth ? Math.floor(u) : labelIndex(u, width);
    if (i < 0 || i >= width) {
      return false;
    }
    nearest[x] = i * columnStride;
    if (smooth) {
      const other = u - i < 0.5 ? i - 1 : i + 1;
      adjacent[x] = Math.max(0, Math.min(width - 1, other)) * columnStride;
      coords[x] = u;
    }
  }

  insideScratch.fill(1, 0, rows * columns);
  let previous = -1;
  let previousNext = -1;
  let edgeCount = 0;
  for (let y = 0; y < rows; y++) {
    const v = sampleCoordinate(yAxis, top + y + 0.5 - yAxis.offset);
    const j = smooth ? Math.floor(v) : labelIndex(v, height);
    const row = j * rowStride;
    const start = y * columns;

    if (!smooth) {
      if (previous === row) {
        labelScratch.copyWithin(start, start - columns, start);
      } else {
        for (let x = 0; x < columns; x++) {
          labelScratch[start + x] = labels[row + nearest[x]];
        }
        previous = row;
      }
      continue;
    }

    // The sampler returns the centre label if the nearest four agree.
    // Only run the weighted reconstruction at a possible boundary.
    const other = v - j < 0.5 ? j - 1 : j + 1;
    const next = Math.max(0, Math.min(height - 1, other)) * rowStride;
    // At magnification several screen rows use the same two source
    // rows. The four labels at each column still agree or disagree,
    // even if the nearer row changed. Only edge weights need resampling.
    if (
      (previous === row && previousNext === next) ||
      (previous === next && previousNext === row)
    ) {
      labelScratch.copyWithin(start, start - columns, start);
      for (let n = 0; n < edgeCount; n++) {
        const x = edges[n];
        labelScratch[start + x] = smooth(coords[x], v);
      }
      continue;
    }
    previous = row;
    previousNext = next;
    edgeCount = 0;
    for (let x = 0; x < columns; x++) {
      const i = nearest[x];
      const k = adjacent[x];
      const label = labels[row + i];
      if (
        label === labels[row + k] &&
        label === labels[next + i] &&
        label === labels[next + k]
      ) {
        labelScratch[start + x] = label;
      } else {
        edges[edgeCount++] = x;
        labelScratch[start + x] = smooth(coords[x], v);
      }
    }
  }
  return true;
}

/**
 * Reads the label under the centre of each canvas pixel of a rectangle into
 * the label scratch, with the nearest pixel of the image, as the GPU image
 * mapper samples a labelmap. A pixel outside the image is marked as such and
 * reads -1, or the nearest edge pixel when the image edges get no outline.
 */
function sampleLabels(
  source: CanvasLabelmapSource,
  transform: DOMMatrixReadOnly,
  left: number,
  top: number,
  columns: number,
  rows: number
): void {
  const { labels, width, height, outlineAtImageEdges } = source;
  const smooth =
    source.outline.smoothEdges &&
    createSmoothLabelSampler(labels, width, height);
  const { a, b, c, d, e, f } = transform;
  const det = a * d - b * c;
  const aligned = b === 0 && c === 0;
  const xAxis = sampleAxis(e, d / det, width, aligned ? a : undefined);
  const yAxis = sampleAxis(f, a / det, height, aligned ? d : undefined);
  if (
    aligned &&
    sampleAligned(source, left, top, xAxis, yAxis, columns, rows, smooth)
  ) {
    return;
  }

  const ib = -b / det;
  const ic = -c / det;
  // Exact quarter turns have a diagonal inverse after swapping source
  // axes. Keep the same inverse coefficients and edge decisions as below.
  if (
    a === 0 &&
    d === 0 &&
    sampleAligned(
      source,
      left,
      top,
      sampleAxis(e, ib, height, c),
      sampleAxis(f, ic, width, b),
      columns,
      rows,
      smooth,
      true
    )
  )
    return;
  const x = left + 0.5 - xAxis.offset;
  for (let row = 0; row < rows; row++) {
    const y = top + row + 0.5 - yAxis.offset;
    const rowU = ic * y;
    const rowV = sampleCoordinate(yAxis, y);
    let index = row * columns;

    for (let column = 0; column < columns; column++, index++) {
      // Incrementing u and v accumulates error across a scanline. On a
      // fractional pixel ratio, a pixel center can lie on a voxel boundary.
      const u = sampleCoordinate(xAxis, x + column) + rowU;
      const v = ib * (x + column) + rowV;
      const iu = smooth ? Math.floor(u) : labelIndex(u, width);
      const iv = smooth ? Math.floor(v) : labelIndex(v, height);

      if (iu >= 0 && iu < width && iv >= 0 && iv < height) {
        labelScratch[index] = smooth ? smooth(u, v) : labels[iv * width + iu];
        insideScratch[index] = 1;
      } else {
        insideScratch[index] = 0;
        labelScratch[index] = outlineAtImageEdges
          ? -1
          : labels[
              Math.min(height - 1, Math.max(0, iv)) * width +
                Math.min(width - 1, Math.max(0, iu))
            ];
      }
    }
  }
}

/**
 * For each pixel of the label scratch, the distance along its row to the
 * nearest pixel of another label on the left and on the right, at most
 * `limit`.
 */
function measureRowDistances(
  columns: number,
  rows: number,
  limit: number
): void {
  for (let row = 0; row < rows; row++) {
    const start = row * columns;
    const end = start + columns;

    leftScratch[start] = limit;

    for (let index = start + 1; index < end; index++) {
      leftScratch[index] =
        labelScratch[index - 1] !== labelScratch[index]
          ? 1
          : Math.min(limit, leftScratch[index - 1] + 1);
    }

    rightScratch[end - 1] = limit;

    for (let index = end - 2; index >= start; index--) {
      rightScratch[index] =
        labelScratch[index + 1] !== labelScratch[index]
          ? 1
          : Math.min(limit, rightScratch[index + 1] + 1);
    }
  }
}

/**
 * Draws a labelmap in the pixels of a canvas as the label outline shader of
 * the GPU image mapper draws it (vtk.js `ImageMapper`, core
 * `vtkStreamingOpenGLImageMapper`): each canvas pixel shows the label under
 * its centre; a pixel of a label is on the outline when a canvas pixel in the
 * square of the outline thickness of that label around it shows another
 * label, and is then drawn with the outline opacity, else with the fill alpha
 * of the label. The thickness is in canvas pixels, whatever the zoom.
 *
 * @param source - The labels, their colours and the outline settings
 * @param transform - From the pixels of the labelmap image (pixel i, j covers
 *   [i, i + 1] x [j, j + 1]) to the pixels of the canvas
 * @param canvasWidth - The width of the canvas in pixels
 * @param canvasHeight - The height of the canvas in pixels
 * @param reuse - A layer of an earlier draw whose buffers are reused
 * @returns The layer
 */
export function drawCanvasLabelmapLayer(
  source: CanvasLabelmapSource,
  transform: DOMMatrixReadOnly,
  canvasWidth: number,
  canvasHeight: number,
  reuse?: CanvasLabelmapLayer
): CanvasLabelmapLayer {
  const layer =
    reuse?.imageData.width === canvasWidth &&
    reuse.imageData.height === canvasHeight
      ? reuse
      : createLayer(canvasWidth, canvasHeight);
  const pixels = layer.imageData.data;
  const { a, b, c, d } = transform;
  const covered =
    !!source.labelBounds &&
    Math.abs(a * d - b * c) > 1e-12 &&
    getImageCanvasBounds(
      transform,
      source.labelBounds,
      canvasWidth,
      canvasHeight
    );

  if (layer.bounds) {
    const { x, y, width, height } = layer.bounds;

    for (let row = y; row < y + height; row++) {
      pixels.fill(
        0,
        (row * canvasWidth + x) * 4,
        (row * canvasWidth + x + width) * 4
      );
    }
  }

  layer.bounds = undefined;

  if (!covered) {
    return layer;
  }

  const { outline, getColor } = source;
  const margin = getMaxOutlineThickness(outline);
  const [x0, x1, y0, y1] = covered;
  const left = x0 - margin;
  const top = y0 - margin;
  const columns = x1 - x0 + 2 * margin;
  const rows = y1 - y0 + 2 * margin;

  ensureScratch(columns * rows, margin > 1);
  sampleLabels(source, transform, left, top, columns, rows);

  if (margin > 1) {
    measureRowDistances(columns, rows, margin + 1);
  }

  let lastLabel = 0;
  // Pack through the same clamped byte format as ImageData so rounding
  // and channel order are unchanged on every architecture.
  const rgba = new Uint32Array(
    pixels.buffer,
    pixels.byteOffset,
    pixels.length / 4
  );
  const colors = new Uint32Array(2);
  const bytes = new Uint8ClampedArray(colors.buffer);
  let thickness = 0;
  let minX = canvasWidth;
  let minY = canvasHeight;
  let maxX = -1;
  let maxY = -1;

  for (let y = y0; y < y1; y++) {
    let index = (y - top) * columns + (x0 - left);
    let offset = y * canvasWidth + x0;
    let first = x1;
    let last = -1;

    for (let x = x0; x < x1; x++, index++, offset++) {
      const label = labelScratch[index];

      if (!insideScratch[index] || label <= 0) {
        continue;
      }

      if (label !== lastLabel) {
        lastLabel = label;
        const color = getColor(label);
        thickness = getOutlineThickness(outline, label);
        bytes[0] = bytes[4] = color[0];
        bytes[1] = bytes[5] = color[1];
        bytes[2] = bytes[6] = color[2];
        bytes[3] = color[3];
        bytes[7] = getOutlineAlpha(outline, label);
        if (!color[3]) colors[0] = 0;
        if (!bytes[7]) colors[1] = 0;
      }

      let onOutline = false;

      // One-pixel outlines only need the eight neighbours. Avoid building
      // two full distance maps for the common case.
      if (thickness === 1) {
        const above = index - columns,
          below = index + columns;
        onOutline =
          labelScratch[index - 1] !== label ||
          labelScratch[index + 1] !== label ||
          labelScratch[above - 1] !== label ||
          labelScratch[above] !== label ||
          labelScratch[above + 1] !== label ||
          labelScratch[below - 1] !== label ||
          labelScratch[below] !== label ||
          labelScratch[below + 1] !== label;
      } else if (thickness > 1) {
        for (let step = -thickness; step <= thickness && !onOutline; step++) {
          const neighbour = index + step * columns;
          onOutline =
            labelScratch[neighbour] !== label ||
            leftScratch[neighbour] <= thickness ||
            rightScratch[neighbour] <= thickness;
        }
      }

      // Inside a run only one column of neighbours is new. Once its
      // three pixels agree, the next pixel also belongs to the fill.
      let end = x + 1;
      if (!onOutline && thickness <= 1) {
        if (thickness === 1) {
          for (
            let n = index + 2;
            end < x1 &&
            insideScratch[n - 1] &&
            labelScratch[n] === label &&
            labelScratch[n - columns] === label &&
            labelScratch[n + columns] === label;
            n++
          ) {
            end++;
          }
        } else {
          for (
            let n = index + 1;
            end < x1 && insideScratch[n] && labelScratch[n] === label;
            n++
          ) {
            end++;
          }
        }
      }
      const value = colors[onOutline ? 1 : 0];
      const length = end - x;
      if (value) {
        if (length === 1) rgba[offset] = value;
        else rgba.fill(value, offset, offset + length);
        if (first === x1) first = x;
        last = end - 1;
      }
      x = end - 1;
      index += length - 1;
      offset += length - 1;
    }
    if (last >= 0) {
      minX = Math.min(minX, first);
      maxX = Math.max(maxX, last);
      minY = Math.min(minY, y);
      maxY = y;
    }
  }

  if (maxX < minX) {
    return layer;
  }

  layer.bounds = {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };

  const context = layer.canvas.getContext('2d');
  const { x, y, width, height } = layer.bounds;

  context.clearRect(0, 0, canvasWidth, canvasHeight);
  context.putImageData(layer.imageData, 0, 0, x, y, width, height);

  return layer;
}

function getComposition(canvas: object): CanvasLabelmapComposition {
  let composition = compositions.get(canvas);

  if (!composition) {
    composition = { layerCount: 0, firstAlpha: 1, sumsReady: false };
    compositions.set(canvas, composition);
  }

  return composition;
}

/**
 * The first translucent image can draw directly. Keep its raster for the
 * weighted blend if another image or a labelmap follows in this pass.
 * Return true when this function already drew the image.
 */
export function composeCanvasFusionImage(
  context: CanvasRenderingContext2D,
  image: TranslucentImage | undefined
): boolean {
  const { canvas } = context;
  if (!image) {
    resetCanvasLabelmapComposition(canvas);
    return false;
  }
  const composition = getComposition(canvas);
  if (!composition.image && !composition.layerCount) {
    composition.image = image;
    return false;
  }
  const bounds = { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const raster = fusionPixels(image, bounds, true);
  if (!raster) return false;
  composeTranslucentLayer(
    context,
    { kind: 'image', imageData: raster.pixels, bounds },
    1
  );
  return true;
}

let imageScratch: HTMLCanvasElement | undefined;

/** Read just the mask bounds when the coloured slice is on a different grid. */
function fusionPixels(
  image: TranslucentImage,
  bounds: CanvasPixelBounds,
  fullCanvas = false
) {
  const [a, b, c, d, e, f] = image.transform;
  const { x, y, width, height } = bounds;
  if (
    a === 1 &&
    d === 1 &&
    !b &&
    !c &&
    !e &&
    !f &&
    (!fullCanvas ||
      (width === image.pixels.width && height === image.pixels.height)) &&
    x + width <= image.pixels.width &&
    y + height <= image.pixels.height
  ) {
    return {
      pixels: image.pixels,
      stride: image.pixels.width,
      start: y * image.pixels.width + x,
    };
  }

  // Use the same interpolation and pixel placement as the image draw.
  const scratch = (imageScratch ??= createCanvas(null, width, height));
  if (scratch.width < width) scratch.width = width;
  if (scratch.height < height) scratch.height = height;
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  if (!ctx || isCanvasContextLost(ctx)) {
    // The image is already on the viewport. Keep drawing masks over it
    // even if the browser cannot provide an intermediate canvas.
    imageScratch = undefined;
    return;
  }
  ctx.globalCompositeOperation = 'copy';
  ctx.imageSmoothingEnabled = !image.nearest;
  ctx.setTransform(a, b, c, d, e - x, f - y);
  ctx.drawImage(image.canvas, 0, 0);
  return {
    pixels: ctx.getImageData(0, 0, width, height),
    stride: width,
    start: 0,
  };
}

/**
 * Starts the sums of the composition from its first layer: alpha weighted
 * colour, alpha and one minus alpha where it drew, nothing elsewhere.
 */
function startSums(
  composition: CanvasLabelmapComposition,
  pixelCount: number
): Float32Array {
  const length = pixelCount * 5;

  if (composition.sums?.length !== length) {
    composition.sums = new Float32Array(length);
  }

  const { sums, firstLayer, firstAlpha } = composition;

  for (let index = 0; index < length; index += 5) {
    sums[index] = 0;
    sums[index + 1] = 0;
    sums[index + 2] = 0;
    sums[index + 3] = 0;
    sums[index + 4] = 1;
  }

  const pixels = firstLayer.imageData.data;
  const { x, y, width, height } = firstLayer.bounds;
  const canvasWidth = firstLayer.imageData.width;

  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) {
      const pixel = row * canvasWidth + column;
      const alpha = (pixels[pixel * 4 + 3] / 255) * firstAlpha;

      if (!alpha) {
        continue;
      }

      const sum = pixel * 5;

      sums[sum] = pixels[pixel * 4] * alpha;
      sums[sum + 1] = pixels[pixel * 4 + 1] * alpha;
      sums[sum + 2] = pixels[pixel * 4 + 2] * alpha;
      sums[sum + 3] = alpha;
      sums[sum + 4] = 1 - alpha;
    }
  }

  composition.sumsReady = true;

  return sums;
}

/**
 * Composes a labelmap layer on a canvas as the GPU composes the translucent
 * layers of a view (vtk.js `OrderIndependentTranslucentPass`, weighted
 * blended): where labelmaps of the same pass overlap, the colour is the
 * alpha weighted mean of their colours, which covers what is below with
 * alpha `1 - prod(1 - alpha)`. The result does not depend on the order of
 * the layers. A layer that overlaps no other is drawn over the canvas.
 *
 * @param context - The context of the canvas, whose transform is ignored
 * @param layer - The layer to compose
 * @param alpha - The opacity of the whole layer
 */
export function composeCanvasLabelmapLayer(
  context: CanvasRenderingContext2D,
  layer: CanvasLabelmapLayer,
  alpha: number
): void {
  composeTranslucentLayer(context, { kind: 'mask', ...layer }, alpha);
}

function composeTranslucentLayer(
  context: CanvasRenderingContext2D,
  layer: TranslucentLayer,
  alpha: number
): void {
  const { bounds } = layer;
  const isMask = layer.kind === 'mask';

  if (!bounds || !(alpha > 0)) {
    return;
  }

  const { canvas } = context;
  const composition = getComposition(canvas);
  const { x, y, width, height } = bounds;

  if (
    composition.layerCount > 0 &&
    (composition.firstLayer?.imageData.width !== canvas.width ||
      composition.firstLayer?.imageData.height !== canvas.height)
  ) {
    resetCanvasLabelmapComposition(canvas);
  }

  const crop = getPlanarCrop(canvas);
  // A disjoint crop clips images and masks to opposite sides of the box.
  if (crop && isMask && composition.firstLayer?.kind === 'image') {
    resetCanvasLabelmapComposition(canvas);
  }
  const image =
    (!crop || !isMask) && composition.image
      ? fusionPixels(composition.image, bounds)
      : undefined;
  if (composition.layerCount === 0 && !image && isMask) {
    if (!canDrawLayer(layer.canvas.getContext('2d'), canvas)) {
      return;
    }
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = alpha;
    context.globalCompositeOperation = 'source-over';
    context.drawImage(layer.canvas, x, y, width, height, x, y, width, height);
    context.restore();
    composition.firstLayer = layer;
    composition.firstAlpha = alpha;
    composition.layerCount = 1;
    return;
  }

  const canvasWidth = canvas.width;
  // Only multiple additional layers need a full canvas of accumulated values.
  let sums: Float32Array | undefined;
  if (composition.layerCount) {
    sums = composition.sumsReady
      ? composition.sums
      : startSums(composition, canvasWidth * canvas.height);
  }
  const region = context.getImageData(x, y, width, height);
  const target = region.data;
  const pixels = layer.imageData.data;

  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      if (
        crop &&
        insideCrop(
          crop.equations,
          (x + column + 0.5) / canvasWidth,
          (y + row + 0.5) / canvas.height
        ) === isMask
      )
        continue;
      const pixel = (y + row) * canvasWidth + x + column;
      const layerAlpha = (pixels[pixel * 4 + 3] / 255) * alpha;

      if (!layerAlpha) {
        continue;
      }

      const sum = pixel * 5;
      // The viewport already includes the fusion image. Count it once in
      // the weighted mean. Keep the sums for subsequent layers separate.
      const imageOffset = image
        ? (image.start + row * image.stride + column) * 4
        : 0;
      const imageAlpha = image ? image.pixels.data[imageOffset + 3] / 255 : 0;
      const maskAlpha = sums?.[sum + 3] ?? 0;
      const maskReveal = sums?.[sum + 4] ?? 1;
      const alphaSum = maskAlpha + imageAlpha;
      const reveal = maskReveal * (1 - imageAlpha);
      const nextAlphaSum = alphaSum + layerAlpha;
      const nextReveal = reveal * (1 - layerAlpha);
      const offset = (row * width + column) * 4;

      for (let channel = 0; channel < 3; channel++) {
        const maskColour = sums?.[sum + channel] ?? 0;
        const colourSum =
          maskColour +
          (image ? image.pixels.data[imageOffset + channel] * imageAlpha : 0);
        const mean = alphaSum > 0 ? colourSum / alphaSum : 0;
        const below = target[offset + channel] - mean * (1 - reveal);
        const added = pixels[pixel * 4 + channel] * layerAlpha;

        target[offset + channel] =
          below * (1 - layerAlpha) +
          ((colourSum + added) / nextAlphaSum) * (1 - nextReveal);
        if (sums) sums[sum + channel] = maskColour + added;
      }

      if (sums) {
        sums[sum + 3] = maskAlpha + layerAlpha;
        sums[sum + 4] = maskReveal * (1 - layerAlpha);
      }
    }
  }

  context.putImageData(region, x, y);
  if (composition.layerCount === 0) {
    composition.firstLayer = layer;
    composition.firstAlpha = alpha;
  }
  composition.layerCount += 1;
}
