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
// Integer input occupies the first 8 KiB. Keep the accumulator at 56 KiB.
// Moving it to the 64 KiB boundary aligned it with cached 4,096-column
// rows and nearly doubled projection time on an M2 Ultra. Float input
// instead occupies the last 16 KiB of scratch space, beyond the mask.
const INDICES = MAX_VECTOR_WIDTH * Int16Array.BYTES_PER_ELEMENT;
const WEIGHTS = INDICES + MAX_VECTOR_WIDTH * Int32Array.BYTES_PER_ELEMENT;
const VALUES = WEIGHTS + MAX_VECTOR_WIDTH * Float64Array.BYTES_PER_ELEMENT;
const MASK = VALUES + (MAX_VECTOR_WIDTH + 4) * Float64Array.BYTES_PER_ELEMENT;
// Four (y, z) weights and up to 512 border counts fit between the mask
// and the Float32 input, even with the narrowest supported output.
const LAYER_WEIGHTS = MASK + MAX_VECTOR_WIDTH;
const BORDERS = LAYER_WEIGHTS + 8 * Float64Array.BYTES_PER_ELEMENT;
const FLOAT_INPUT =
  SCRATCH_BYTES - MAX_VECTOR_WIDTH * Float32Array.BYTES_PER_ELEMENT;
const FRAME_STRIDE = 5;

type VectorOps = {
  data: PixelDataTypedArray;
  mix?(
    a: number,
    b: number,
    values: number,
    n: number,
    weight: number,
    floatOutput: number
  ): void;
  range(offset: number, blocks: number): void;
  max?(dest: number, source: number, blocks: number): void;
  min?(dest: number, source: number, blocks: number): void;
  row?(
    src: number,
    values: number,
    indices: number,
    weights: number,
    width: number,
    exact: number,
    columns: number,
    trim: number
  ): number;
  projectPair(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
    g: number,
    h: number,
    values: number,
    width: number,
    weights: number,
    repeat: number,
    combine: number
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
          projectPair: exports.projectPair as VectorOps['projectPair'],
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
 * A straight slab visits alternating sides of its centre. Each complete
 * row must extend the interval by exactly one row. Reject gaps, repeated
 * rows and partial-width cuts before taking a single view of the interval.
 */
function contiguousRowStart(reads: Int32Array, layers: number, width: number) {
  let first = reads[0];
  let last = first;
  for (let i = 1; i < layers; i++) {
    const row = reads[2 * i];
    if (row === first - width) first = row;
    else if (row === last + width) last = row;
    else return;
  }
  return first;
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
  const firstRow =
    !acrossFrames && layers * rowLength <= data.length
      ? contiguousRowStart(reads, layers, rowLength)
      : undefined;
  return {
    layers,
    maxRows: Math.floor(data.length / (2 * rowLength)),
    reduce(frame: number, offset: number, count: number) {
      const bytes = count * data.BYTES_PER_ELEMENT;
      if (firstRow !== undefined && count === rowLength) {
        // Integer min and max can reduce rows in any order. Fold the
        // upper half onto the lower half and keep an unpaired middle row.
        const start = offset + firstRow;
        const source = frames[frame - firstFrame];
        data.set(source.subarray(start, start + layers * count));
        let remaining = layers;
        while (remaining > 1) {
          const keep = Math.ceil(remaining / 2);
          reduce(0, keep * bytes, ((remaining - keep) * bytes) / 16);
          remaining = keep;
        }
        return data.subarray(0, count);
      }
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

  const { data, row, project, projectPair } = ops;
  const floating = data instanceof Float32Array;
  const input = floating
    ? new Float32Array(data.buffer, FLOAT_INPUT, columns)
    : data;
  let invalid = false;
  // Single rows go straight to a Float32 grid. Slab layers still accumulate
  // in doubles. The row cache and the extrema always use doubles.
  const values =
    combine === SINGLE_ROW
      ? new Float32Array(data.buffer, VALUES, width)
      : new Float64Array(data.buffer, VALUES, width);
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
  // stride of either +5 or -5 gives four distinct slots even across a wrap.
  const rowBytes = Math.ceil(width / 2) * 16;
  const cacheBytes = data.buffer.byteLength - SCRATCH_BYTES;
  const slots = 2 ** Math.floor(Math.log2(cacheBytes / rowBytes));
  const tags = new Float64Array(slots).fill(-1);
  let frameStride = combine === SINGLE_ROW ? FRAME_STRIDE : undefined;
  const fractions =
    combine === SINGLE_ROW
      ? undefined
      : new Float64Array(data.buffer, LAYER_WEIGHTS, 8);
  // A short row costs less to project than to scan for flat borders.
  const trim = combine !== SINGLE_ROW && width >= 256;
  const borders = trim
    ? new Uint16Array(data.buffer, BORDERS, slots)
    : undefined;
  let margin = 0;

  // Every column in a flat border has had identical inputs at every
  // layer so far. If a later layer exposes more columns, restore their
  // accumulated values before projecting the wider interval.
  function widen(next: number) {
    if (margin < width) {
      values.fill(values[margin], next, margin);
      values.fill(values[width - margin - 1], width - margin, width - next);
    }
    margin = next;
  }

  function projectOne(
    a: number,
    b: number,
    c: number,
    d: number,
    dy: number,
    dz: number
  ) {
    const offset = margin * Float64Array.BYTES_PER_ELEMENT;
    project(
      a + offset,
      b + offset,
      c + offset,
      d + offset,
      VALUES + offset,
      width - 2 * margin,
      dy,
      dz,
      combine
    );
  }

  // Hold at most one layer between iterations. Its four pointers must
  // be consumed before any of their cache slots can be reused.
  let pending = false;
  let firstA: number, firstB: number, firstC: number, firstD: number;
  let pendingRow: number, pendingFrame: number;
  function flush() {
    projectOne(firstA, firstB, firstC, firstD, fractions[0], fractions[1]);
    pending = false;
  }

  // Only fractional frame positions reach the paired kernel. Reusing
  // the cell also requires the same four neighbours, without clamping.
  function reuseCell(y: number, z: number, j: number, k: number, at: number) {
    const dy = y - j;
    const dz = z - k;
    if (!(dy >= 0 && dy < 1 && dz > 0 && dz < 1 && y <= rows - 1)) return false;
    fractions[at] = dy;
    fractions[at + 1] = dz;
    return true;
  }

  function expandRow(y: number, z: number, pointer: number) {
    if (
      pending &&
      (pointer === firstA ||
        pointer === firstB ||
        pointer === firstC ||
        pointer === firstD)
    )
      flush();
    const offset = y * columns;
    input.set(frames[z - firstFrame].subarray(offset, offset + columns));
    return row(
      input.byteOffset,
      pointer,
      INDICES,
      WEIGHTS,
      width,
      Number(exact),
      columns,
      Number(trim)
    );
  }

  function source(y: number, z: number) {
    const slot = (y + z * frameStride) & (slots - 1);
    const pointer = SCRATCH_BYTES + slot * rowBytes;
    const tag = z * rows + y;
    if (tags[slot] !== tag) {
      tags[slot] = tag;
      const border = expandRow(y, z, pointer);
      if (border < 0) {
        invalid = true;
        return pointer;
      }
      if (trim) borders[slot] = border;
    }
    if (margin && borders[slot] < margin) widen(borders[slot]);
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
    /** Return the number of layers in the volume. An unsupported float
     * returns undefined with the starts intact for the scalar sampler. */
    project(starts: Float64Array, layerCount: number, rowStep: Point3) {
      if (invalid) return;
      if (combine !== SINGLE_ROW)
        values.fill(
          combine === COMBINE_MAXIMUM
            ? -Infinity
            : combine === COMBINE_MINIMUM
              ? Infinity
              : 0
        );
      if (frameStride === undefined) {
        // Offsets run from the centre outwards. Along a steep slab the
        // row and frame offsets can cancel, evicting the same rows over
        // and over. Reverse the stride only if both halves of the slab
        // then fit without wrapping, including one neighbour on each axis.
        const last = (layerCount - 1) * 3;
        const dy = starts[last + 1] - starts[1];
        const dz = starts[last + 2] - starts[2];
        const reach = Math.abs(dy) + 1 + FRAME_STRIDE * (Math.abs(dz) + 1);
        frameStride =
          dy * dz < 0 && 2 * reach <= slots ? -FRAME_STRIDE : FRAME_STRIDE;
      }
      margin = trim ? width : 0;
      let count = 0;
      for (let layer = 0; layer < layerCount; layer++) {
        const at = 3 * layer;
        const j = starts[at + 1];
        const k = starts[at + 2];
        if (!inside(j, rows) || !inside(k, slices)) {
          if (combine === SINGLE_ROW) return 0;
          continue;
        }
        const y = Math.min(rows - 1, Math.max(0, j));
        const z = Math.min(slices - 1, Math.max(0, k));
        const y0 = Math.floor(y);
        const z0 = Math.floor(z);
        const y1 = Math.min(rows - 1, y0 + 1);
        const z1 = Math.min(slices - 1, z0 + 1);
        const a = source(y0, z0);
        const b = source(y1, z0);
        const skip = !floating && z === z0;
        const c = skip ? a : source(y0, z1);
        const d = skip ? b : source(y1, z1);
        if (invalid) return;
        count++;
        if (combine === SINGLE_ROW) {
          // A single cut has no accumulator or flat margins.
          project(a, b, c, d, VALUES, width, y - y0, z - z0, combine);
        } else if (z === z0) {
          if (pending) flush();
          projectOne(a, b, c, d, y - y0, z - z0);
        } else if (!pending) {
          firstA = a;
          firstB = b;
          firstC = c;
          firstD = d;
          pendingRow = y0;
          pendingFrame = z0;
          fractions[0] = y - y0;
          fractions[1] = z - z0;
          pending = true;
        } else {
          fractions[2] = y - y0;
          fractions[3] = z - z0;
          // Layers alternate sides of the focal plane. When the next
          // pair is still in these cells, only their weights change.
          const repeat =
            layer + 2 < layerCount &&
            reuseCell(
              starts[at + 4],
              starts[at + 5],
              pendingRow,
              pendingFrame,
              4
            ) &&
            reuseCell(starts[at + 7], starts[at + 8], y0, z0, 6);
          const offset = margin * Float64Array.BYTES_PER_ELEMENT;
          projectPair(
            firstA + offset,
            firstB + offset,
            firstC + offset,
            firstD + offset,
            a + offset,
            b + offset,
            c + offset,
            d + offset,
            VALUES + offset,
            width - 2 * margin,
            LAYER_WEIGHTS,
            Number(repeat),
            combine
          );
          pending = false;
          if (repeat) {
            layer += 2;
            count += 2;
          }
        }
      }
      if (pending) flush();
      if (margin && count) widen(0);
      // Commit the steps together. A zero-weight neighbour in the very
      // last layer can still force this entire row back to JavaScript.
      for (let at = 0; at < 3 * layerCount; at += 3) {
        starts[at + 1] += rowStep[1];
        starts[at + 2] += rowStep[2];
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
  // Reserve room for doubles even when WASM packs the final floats into
  // the first half. The two lanes per extremum stay at the same offsets.
  const block = 8192;
  const second = block * data.BYTES_PER_ELEMENT;
  const output = second * 2;
  const doubles = new Float64Array(data.buffer, output, block + 4);
  const floatOutput = pixels instanceof Float32Array;
  const values = floatOutput
    ? new Float32Array(data.buffer, output, block)
    : doubles;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < pixels.length; i += block) {
    const count = Math.min(block, pixels.length - i);
    const offset = start + i;
    data.set(a.subarray(offset, offset + count));
    data.set(b.subarray(offset, offset + count), block);
    mix(0, second, output, count, weight, Number(floatOutput));
    pixels.set(values.subarray(0, count), i);
    min = Math.min(min, doubles[count], doubles[count + 1]);
    max = Math.max(max, doubles[count + 2], doubles[count + 3]);
  }
  return { min, max };
}
