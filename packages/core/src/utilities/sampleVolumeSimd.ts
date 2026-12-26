import type { PixelDataTypedArray, Point3 } from '../types';
import { SOURCE_SLICE_INDEX_TOLERANCE } from '../RenderingEngine/Viewports/Planar/planarCPUVolumeSamplingUtils';
import binary from './resliceWasm.generated';
import {
  COMBINE_MAXIMUM,
  COMBINE_MINIMUM,
  SINGLE_ROW,
} from './sampleVolumeRows';

// One lazy, fixed-size module per JS realm. Range scans, straight slabs,
// plane interpolation and oblique projections share the first two 64 KiB
// pages. The last eight pages hold a bounded cache for the current grid.
// All operations finish synchronously and leave no volume data referenced.
const SCRATCH_BYTES = 128 * 1024;
export const MIN_VECTOR_WIDTH = 128;
export const MAX_VECTOR_WIDTH = 4096;
const INDICES = MAX_VECTOR_WIDTH * Int16Array.BYTES_PER_ELEMENT;
const WEIGHTS = INDICES + MAX_VECTOR_WIDTH * Int32Array.BYTES_PER_ELEMENT;
const VALUES = WEIGHTS + MAX_VECTOR_WIDTH * Float64Array.BYTES_PER_ELEMENT;
const MASK = VALUES + (MAX_VECTOR_WIDTH + 4) * Float64Array.BYTES_PER_ELEMENT;

type VectorOps = {
  data: PixelDataTypedArray;
  mix?(a: number, b: number, values: number, n: number, weight: number): void;
  range(offset: number, blocks: number): void;
  max?(dest: number, source: number, blocks: number): void;
  min?(dest: number, source: number, blocks: number): void;
  row?(
    src: number,
    values: number,
    indices: number,
    weights: number,
    width: number,
    exact: number
  ): void;
  project(
    a: number,
    b: number,
    c: number,
    d: number,
    values: number,
    width: number,
    dy: number,
    dz: number,
    combine: number
  ): void;
};

let operations: Map<Function, VectorOps> | undefined;

/** Lazy and optional. Cache a failed attempt as well, including a CSP refusal. */
function getVectors(pixels: PixelDataTypedArray): VectorOps | undefined {
  if (!operations) {
    operations = new Map();
    try {
      const bytes = Uint8Array.from(atob(binary), (c) => c.charCodeAt(0));
      const { exports } = new WebAssembly.Instance(
        new WebAssembly.Module(bytes)
      );
      const buffer = (exports.memory as WebAssembly.Memory).buffer;
      for (const [ctor, key] of [
        [Int16Array, 'i16x8'],
        [Uint16Array, 'u16x8'],
        [Uint8Array, 'u8x16'],
        [Float32Array, 'f32x4'],
      ] as const) {
        operations.set(ctor, {
          data: new ctor(buffer, 0, SCRATCH_BYTES / ctor.BYTES_PER_ELEMENT),
          mix: exports['mix_' + key] as VectorOps['mix'],
          range: exports['range_' + key] as VectorOps['range'],
          max: exports['max_' + key] as VectorOps['max'],
          min: exports['min_' + key] as VectorOps['min'],
          project: exports.project as VectorOps['project'],
          row: exports['row_' + key] as VectorOps['row'],
        });
      }
    } catch {
      // Unsupported runtimes keep the regular typed-array path.
    }
  }
  return operations.get(pixels.constructor);
}

/** Extrema of the stored values. Leave short arrays and NaNs to the scalar scan. */
export function vectorRange(pixels: PixelDataTypedArray) {
  if (pixels.length < 4096) return;
  const simd = getVectors(pixels);
  if (!simd) return;

  const { data, range } = simd;
  const lanes = 16 / data.BYTES_PER_ELEMENT;
  let min = Infinity;
  let max = -Infinity;
  let i = 0;

  while (i + lanes * 2 <= pixels.length) {
    const blocks = Math.floor(Math.min(pixels.length - i, data.length) / lanes);
    const end = i + blocks * lanes;
    data.set(pixels.subarray(i, end));
    range(0, blocks);
    for (let x = 0; x < lanes; x++) {
      min = Math.min(min, data[x]);
      max = Math.max(max, data[x + lanes]);
    }
    i = end;
  }
  for (; i < pixels.length; i++) {
    min = Math.min(min, pixels[i]);
    max = Math.max(max, pixels[i]);
  }
  if (pixels instanceof Float32Array) {
    if (Number.isNaN(min) || Number.isNaN(max)) return;
    // The scalar loop keeps the first zero in case of a tie, even for -0.
    if (min === 0 || max === 0) {
      const zero = pixels[pixels.indexOf(0)];
      if (min === 0) min = zero;
      if (max === 0) max = zero;
    }
  }
  return { min, max };
}

/**
 * Coalesce runs of whole, contiguous integer layers. The mixed layers that
 * follow the run still use their original weights and double accumulator.
 */
export function createLayerReducer(
  frames: PixelDataTypedArray[],
  firstFrame: number,
  reads: Int32Array,
  weights: Float64Array,
  usedLayers: number,
  rowLength: number,
  acrossFrames: boolean,
  maximum: boolean
) {
  if (
    !frames.length ||
    rowLength < 256 ||
    rowLength % 16 ||
    rowLength > 32768 ||
    !frames.every((f) => f.constructor === frames[0].constructor)
  )
    return;
  const ops = getVectors(frames[0]);
  const reduce = maximum ? ops?.max : ops?.min;
  if (!reduce) return;

  let layers = 0;
  while (layers < usedLayers && weights[2 * layers] === 0) layers++;
  if (layers < 3) return;
  const { data } = ops;
  return {
    layers,
    maxRows: Math.floor(data.length / (2 * rowLength)),
    reduce(frame: number, offset: number, count: number) {
      const bytes = count * data.BYTES_PER_ELEMENT;
      for (let layer = 0; layer < layers; layer++) {
        const read = reads[2 * layer];
        const source = frames[(acrossFrames ? read : frame) - firstFrame];
        const start = offset + (acrossFrames ? 0 : read);
        data.set(source.subarray(start, start + count), layer ? count : 0);
        if (layer) reduce(0, bytes, bytes / 16);
      }
      return data.subarray(0, count);
    },
  };
}

function inside(index: number, dimension: number) {
  return (
    index >= -0.5 - SOURCE_SLICE_INDEX_TOLERANCE &&
    index <= dimension - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE
  );
}

/**
 * Project a row of a tilted or enlarged image. Its layers must all use
 * exactly the same column coordinates. Only integer data may skip samples
 * of zero weight, because even a zero-weight NaN would affect interpolation.
 */
export function createRowProjector(
  dimensions: Point3,
  width: number,
  start: number,
  step: number,
  frames: PixelDataTypedArray[],
  firstFrame: number,
  combine: number
) {
  const [columns, rows, slices] = dimensions;
  if (
    width < MIN_VECTOR_WIDTH ||
    width > MAX_VECTOR_WIDTH ||
    columns < 2 ||
    columns > MAX_VECTOR_WIDTH ||
    !frames.length ||
    !frames.every((f) => f.constructor === frames[0].constructor)
  )
    return;
  const ops = getVectors(frames[0]);
  if (!ops?.row) return;

  const { data, row, project } = ops;
  const values = new Float64Array(data.buffer, VALUES, width);
  const exact =
    width === columns &&
    width % 2 === 0 &&
    ((start === columns - 1 && step === -1) || (start === 0 && step === 1));
  const outside = exact ? undefined : new Uint8Array(data.buffer, MASK, width);
  let left = 0;
  let right = width;
  if (!exact) {
    const indices = new Int32Array(data.buffer, INDICES, MAX_VECTOR_WIDTH);
    const weights = new Float64Array(data.buffer, WEIGHTS, MAX_VECTOR_WIDTH);
    // Match the scalar loop's accumulation. The last voxel can be read
    // from the preceding pair at weight one, without reading past the row.
    for (let x = 0, i = start; x < width; x++, i += step) {
      outside[x] = inside(i, columns) ? 0 : 1;
      if (outside[x] && inside(start + x * step, columns)) return;
      const a = Math.max(0, Math.min(columns - 1, i));
      indices[x] = Math.min(columns - 2, Math.floor(a));
      weights[x] = a - indices[x];
    }
    // A single plane reports its range before conversion to Float32.
    // Repeat a real sample for padded lanes so they cannot widen the range.
    // The caller restores the outside value and includes it in the extrema.
    if (combine === SINGLE_ROW) {
      left = outside.indexOf(0);
      if (left < 0) return;
      right = outside.lastIndexOf(0) + 1;
      if (left || right < width) {
        indices.fill(indices[left], 0, left);
        weights.fill(weights[left], 0, left);
        indices.fill(indices[left], right, width);
        weights.fill(weights[left], right, width);
      }
    }
    if (width % 2) {
      indices[width] = indices[width - 1];
      weights[width] = weights[width - 1];
    }
  }

  // Two doubles per vector. Round the slot count down to a power of
  // two, at least 16 even at maximum width. Rows (y, y+1) in consecutive
  // slices must occupy distinct slots throughout one interpolation. A
  // stride of five gives offsets 0, 1, 5 and 6, also across a wrap.
  const rowBytes = Math.ceil(width / 2) * 16;
  const cacheBytes = data.buffer.byteLength - SCRATCH_BYTES;
  const slots = 2 ** Math.floor(Math.log2(cacheBytes / rowBytes));
  const tags = new Float64Array(slots).fill(-1);
  function source(y: number, z: number) {
    const slot = (y + z * 5) & (slots - 1);
    const pointer = SCRATCH_BYTES + slot * rowBytes;
    const tag = z * rows + y;
    if (tags[slot] !== tag) {
      tags[slot] = tag;
      const offset = y * columns;
      data.set(frames[z - firstFrame].subarray(offset, offset + columns));
      row(0, pointer, INDICES, WEIGHTS, width, Number(exact));
    }
    return pointer;
  }

  return {
    values,
    left,
    right,
    range:
      combine === SINGLE_ROW
        ? new Float64Array(data.buffer, VALUES + rowBytes, 4)
        : undefined,
    outside,
    first: exact ? start : 0,
    stride: exact ? step : 1,
    /** Returns the number of layers of the row that lie in the volume. A slab
     * advances the starts to the next row in any case, a single row does not
     * when it lies beside the volume. */
    project(starts: Float64Array, layerCount: number, rowStep: Point3) {
      if (
        combine === SINGLE_ROW &&
        (!inside(starts[1], rows) || !inside(starts[2], slices))
      )
        return 0;
      if (combine !== SINGLE_ROW)
        values.fill(
          combine === COMBINE_MAXIMUM
            ? -Infinity
            : combine === COMBINE_MINIMUM
              ? Infinity
              : 0
        );
      let count = 0;
      for (let layer = 0; layer < layerCount; layer++) {
        const at = 3 * layer;
        const j = starts[at + 1];
        const k = starts[at + 2];
        starts[at + 1] += rowStep[1];
        starts[at + 2] += rowStep[2];
        if (!inside(j, rows) || !inside(k, slices)) continue;
        const y = Math.min(rows - 1, Math.max(0, j));
        const z = Math.min(slices - 1, Math.max(0, k));
        const y0 = Math.floor(y);
        const z0 = Math.floor(z);
        const y1 = Math.min(rows - 1, y0 + 1);
        const z1 = Math.min(slices - 1, z0 + 1);
        const a = source(y0, z0);
        const b = source(y1, z0);
        const c = z === z0 ? a : source(y0, z1);
        const d = z === z0 ? b : source(y1, z1);
        project(a, b, c, d, VALUES, width, y - y0, z - z0, combine);
        count++;
      }
      return count;
    },
  };
}

/** Mix complete source rows between two planes. The shader consumes the
 * converted output, but the caller also needs the exact, pre-conversion
 * range. Keep both the interpolation and the range in double precision. */
export function mixFrames(
  a: PixelDataTypedArray,
  b: PixelDataTypedArray,
  start: number,
  pixels: PixelDataTypedArray,
  weight: number
) {
  if (
    a.constructor !== b.constructor ||
    pixels.length < 4096 ||
    pixels.length % 2
  )
    return;
  const ops = getVectors(a);
  if (!ops?.mix) return;
  const { data, mix } = ops;
  // Two Int16 input blocks followed by doubles and two lanes per extremum.
  const block = 8192;
  const second = block * data.BYTES_PER_ELEMENT;
  const output = second * 2;
  const values = new Float64Array(data.buffer, output, block + 4);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < pixels.length; i += block) {
    const count = Math.min(block, pixels.length - i);
    const offset = start + i;
    data.set(a.subarray(offset, offset + count));
    data.set(b.subarray(offset, offset + count), block);
    mix(0, second, output, count, weight);
    pixels.set(values.subarray(0, count), i);
    min = Math.min(min, values[count], values[count + 1]);
    max = Math.max(max, values[count + 2], values[count + 3]);
  }
  return { min, max };
}
