import type { PixelDataTypedArray, Point3 } from '../types';
import {
  NEAREST_VOXEL_TIE_EPSILON,
  SOURCE_SLICE_INDEX_TOLERANCE,
} from '../RenderingEngine/Viewports/Planar/planarCPUVolumeSamplingUtils';

// These operation codes are shared with wasm/reslice/reslice.cpp.
export const COMBINE_MAXIMUM = 0;
export const COMBINE_MINIMUM = 1;
export const COMBINE_SUM = 2;
export const SINGLE_ROW = 3;

export enum RowSample {
  /** A slice needs its voxel reader. Fall back to point sampling. */
  Unavailable,
  Clipped,
  Complete,
}

/**
 * A cut tilted about the i axis, or a screen grid aligned to the image,
 * samples the same i positions on every row. Compute columns once, including
 * clamped edges. Repeated addition and the order of the three linear mixes
 * must match sampleVolumeGrid, even for the last pixel of a long row.
 */
export function createRowSampler(
  dimensions: Point3,
  width: number,
  startI: number,
  stepI: number,
  nearest: boolean,
  outside: number,
  frameAt: (k: number) => PixelDataTypedArray | null,
  reuseRows = false
) {
  const [columns, rows, slices] = dimensions;
  const low = -0.5 - SOURCE_SLICE_INDEX_TOLERANCE;
  const left = new Int32Array(width);
  const right = new Int32Array(width);
  const weights = new Float64Array(width);
  let first = width;
  let end = 0;
  let i = startI;
  let consecutive = Math.abs(stepI) === 1 && Number.isInteger(startI);

  for (let x = 0; x < width; x++, i += stepI) {
    if (i >= low && i <= columns - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE) {
      first = Math.min(first, x);
      end = x + 1;
      const value = Math.min(Math.max(i, 0), columns - 1);
      const index = nearest
        ? Math.floor(value + 0.5 - NEAREST_VOXEL_TIE_EPSILON)
        : Math.floor(value);
      consecutive &&= value === i;
      left[x] = index;
      right[x] = Math.min(index + 1, columns - 1);
      weights[x] = value - index;
    }
  }

  // Consecutive rows/slices occupy different parity slots. A slot is reused
  // only while it still names the same frame and offset in this grid.
  const cache =
    reuseRows && !nearest && !consecutive
      ? Array.from({ length: 4 }, () => ({
          frame: null as PixelDataTypedArray | null,
          offset: -1,
          values: new Float64Array(width),
        }))
      : undefined;
  function horizontal(frame: PixelDataTypedArray, j: number, k: number) {
    const slot = cache[((k & 1) << 1) | (j & 1)];
    const offset = j * columns;
    const { values } = slot;
    if (frame !== slot.frame || offset !== slot.offset) {
      slot.frame = frame;
      slot.offset = offset;
      for (let x = first; x < end; x++) {
        const di = weights[x];
        values[x] =
          frame[offset + left[x]] * (1 - di) + frame[offset + right[x]] * di;
      }
    }
    return values;
  }

  return function sampleRow(
    j: number,
    k: number,
    target: Float64Array,
    maximize = false
  ): RowSample {
    if (
      !(
        j >= low &&
        j <= rows - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE &&
        k >= low &&
        k <= slices - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE
      ) ||
      first >= end
    ) {
      if (!maximize) target.fill(outside, 0, width);
      return RowSample.Clipped;
    }

    const status =
      first === 0 && end === width ? RowSample.Complete : RowSample.Clipped;
    if (first) target.fill(outside, 0, first);
    if (end < width) target.fill(outside, end, width);
    const y = Math.min(Math.max(j, 0), rows - 1);
    const z = Math.min(Math.max(k, 0), slices - 1);

    if (nearest) {
      const source = frameAt(Math.floor(z + 0.5 - NEAREST_VOXEL_TIE_EPSILON));
      if (!source) return RowSample.Unavailable;
      const offset = Math.floor(y + 0.5 - NEAREST_VOXEL_TIE_EPSILON) * columns;
      for (let x = first; x < end; x++) {
        const value = source[offset + left[x]];
        target[x] = maximize ? Math.max(target[x], value) : value;
      }
      return status;
    }

    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const lower = frameAt(z0);
    const z1 = Math.min(z0 + 1, slices - 1);
    const upper = frameAt(z1);
    if (!lower || !upper) return RowSample.Unavailable;

    const row0 = y0 * columns;
    const y1 = Math.min(y0 + 1, rows - 1);
    const row1 = y1 * columns;
    const dj = y - y0;
    const dk = z - z0;
    const keepJ = 1 - dj;
    const keepK = 1 - dk;

    const integer = !(
      lower instanceof Float32Array ||
      lower instanceof Float64Array ||
      upper instanceof Float32Array ||
      upper instanceof Float64Array
    );
    if (integer && dk === 0) {
      for (let x = first; x < end; x++) {
        const a = left[x],
          b = right[x],
          di = weights[x];
        const c00 = lower[row0 + a] * (1 - di) + lower[row0 + b] * di;
        const c10 = lower[row1 + a] * (1 - di) + lower[row1 + b] * di;
        const value = c00 * keepJ + c10 * dj;
        target[x] = maximize ? Math.max(target[x], value) : value;
      }
      return status;
    }
    if (consecutive && integer) {
      for (let x = first; x < end; x++) {
        const i = left[x];
        const c0 = lower[row0 + i] * keepJ + lower[row1 + i] * dj;
        const c1 = upper[row0 + i] * keepJ + upper[row1 + i] * dj;
        const value = c0 * keepK + c1 * dk;
        target[x] = maximize ? Math.max(target[x], value) : value;
      }
      return status;
    }
    if (cache) {
      const a = horizontal(lower, y0, z0);
      const b = horizontal(lower, y1, z0);
      const c = horizontal(upper, y0, z1);
      const d = horizontal(upper, y1, z1);
      for (let x = first; x < end; x++) {
        const c0 = a[x] * keepJ + b[x] * dj;
        const c1 = c[x] * keepJ + d[x] * dj;
        const value = c0 * keepK + c1 * dk;
        target[x] = maximize ? Math.max(target[x], value) : value;
      }
      return status;
    }
    for (let x = first; x < end; x++) {
      const a = left[x];
      const b = right[x];
      const di = weights[x];
      const keepI = 1 - di;
      const c00 = lower[row0 + a] * keepI + lower[row0 + b] * di;
      const c10 = lower[row1 + a] * keepI + lower[row1 + b] * di;
      const c01 = upper[row0 + a] * keepI + upper[row0 + b] * di;
      const c11 = upper[row1 + a] * keepI + upper[row1 + b] * di;
      const c0 = c00 * keepJ + c10 * dj;
      const c1 = c01 * keepJ + c11 * dj;
      const value = c0 * keepK + c1 * dk;
      target[x] = maximize ? Math.max(target[x], value) : value;
    }
    return status;
  };
}

/** A row crossing i and j while k is constant needs only one pair of frames. */
export function createFrameSampler(
  dimensions: Point3,
  width: number,
  stepI: number,
  stepJ: number,
  nearest: boolean,
  outside: number,
  frameAt: (k: number) => PixelDataTypedArray | null
) {
  const [columns, rows, slices] = dimensions;
  const low = -0.5 - SOURCE_SLICE_INDEX_TOLERANCE;
  const highI = columns - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE;
  const highJ = rows - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE;
  const highK = slices - 0.5 + SOURCE_SLICE_INDEX_TOLERANCE;
  const lastI = columns - 1;
  const lastJ = rows - 1;
  return function sample(
    i: number,
    j: number,
    k: number,
    out: Float64Array,
    maximize = false
  ) {
    if (!(k >= low && k <= highK)) {
      if (!maximize) out.fill(outside, 0, width);
      return RowSample.Clipped;
    }
    const z = Math.min(slices - 1, Math.max(0, k));
    const z0 = nearest
      ? Math.floor(z + 0.5 - NEAREST_VOXEL_TIE_EPSILON)
      : Math.floor(z);
    const lower = frameAt(z0);
    const upper = nearest ? lower : frameAt(Math.min(slices - 1, z0 + 1));
    if (!lower || !upper) return RowSample.Unavailable;
    const dk = z - z0;
    const single =
      dk === 0 &&
      !(
        upper instanceof Float32Array ||
        upper instanceof Float64Array ||
        lower instanceof Float32Array ||
        lower instanceof Float64Array
      );
    let x = 0;
    while (x < width && !(i >= low && i <= highI && j >= low && j <= highJ)) {
      if (!maximize) out[x] = outside;
      x++;
      i += stepI;
      j += stepJ;
    }
    const first = x;
    // A NaN in a partial maximum marks a previously missing pixel.
    if (nearest) {
      for (
        ;
        x < width && i >= low && i <= highI && j >= low && j <= highJ;
        x++, i += stepI, j += stepJ
      ) {
        const a = Math.min(
          lastI,
          Math.max(0, Math.floor(i + 0.5 - NEAREST_VOXEL_TIE_EPSILON))
        );
        const b = Math.min(
          lastJ,
          Math.max(0, Math.floor(j + 0.5 - NEAREST_VOXEL_TIE_EPSILON))
        );
        const value = lower[b * columns + a];
        out[x] =
          maximize && out[x] === out[x] ? Math.max(out[x], value) : value;
      }
    } else {
      while (x < width && i >= low && i <= highI && j >= low && j <= highJ) {
        // Keep the interior loop free of per-point clamping, and use
        // consecutive offsets. Only edge pixels repeat a border voxel.
        if (i >= 0 && i < lastI && j >= 0 && j < lastJ) {
          do {
            const i0 = Math.floor(i),
              j0 = Math.floor(j);
            const a = j0 * columns + i0,
              b = a + columns;
            const di = i - i0,
              dj = j - j0;
            const c00 = lower[a] * (1 - di) + lower[a + 1] * di;
            const c10 = lower[b] * (1 - di) + lower[b + 1] * di;
            let value = c00 * (1 - dj) + c10 * dj;
            if (!single) {
              const c01 = upper[a] * (1 - di) + upper[a + 1] * di;
              const c11 = upper[b] * (1 - di) + upper[b + 1] * di;
              const c1 = c01 * (1 - dj) + c11 * dj;
              value = value * (1 - dk) + c1 * dk;
            }
            out[x] =
              maximize && out[x] === out[x] ? Math.max(out[x], value) : value;
            x++;
            i += stepI;
            j += stepJ;
          } while (x < width && i >= 0 && i < lastI && j >= 0 && j < lastJ);
          continue;
        }
        const ci = Math.min(lastI, Math.max(0, i));
        const cj = Math.min(lastJ, Math.max(0, j));
        const i0 = Math.floor(ci);
        const j0 = Math.floor(cj);
        const a = j0 * columns + i0;
        const b = Math.min(lastJ, j0 + 1) * columns + i0;
        const right = i0 < lastI ? 1 : 0;
        const di = ci - i0;
        const dj = cj - j0;
        const c00 = lower[a] * (1 - di) + lower[a + right] * di;
        const c10 = lower[b] * (1 - di) + lower[b + right] * di;
        let value = c00 * (1 - dj) + c10 * dj;
        if (!single) {
          const c01 = upper[a] * (1 - di) + upper[a + right] * di;
          const c11 = upper[b] * (1 - di) + upper[b + right] * di;
          const c1 = c01 * (1 - dj) + c11 * dj;
          value = value * (1 - dk) + c1 * dk;
        }
        out[x] =
          maximize && out[x] === out[x] ? Math.max(out[x], value) : value;
        x++;
        i += stepI;
        j += stepJ;
      }
    }
    if (!maximize && x < width) out.fill(outside, x, width);
    return first === 0 && x === width ? RowSample.Complete : RowSample.Clipped;
  };
}
