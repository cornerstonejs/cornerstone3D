import { createPositionCallback } from '@cornerstonejs/core/utilities/createPositionCallback';
import { createGrid, getAxes, type Axis } from './grid';
import type { Labelmap } from '@cornerstonejs/polyseg-wasm';

type Source = Labelmap & { segmentIndex: number };

// For an axis-aligned source, one world coordinate determines one source
// index. Cache the original worldToIndex result at each target sample. Test
// the continuous extent before rounding, as in the general projection.
function projectedOffsets(axes: Axis[], source, dimensions: Int32Array) {
  const offsets: Int32Array[] = [];
  const strides = [1, dimensions[0], dimensions[0] * dimensions[1]];
  const world = [0, 0, 0];
  for (let d = 0; d < 3; d++) {
    const { dimension, positions, stride } = axes[d];
    const indices = new Int32Array(positions.length);
    for (let i = 0; i < positions.length; i++) {
      world[d] = positions[i];
      const index = source.worldToIndex(world)[d];
      const dest = stride > 0 ? i : positions.length - 1 - i;
      indices[dest] =
        index < 0 || index > dimensions[d] - 1
          ? -1
          : Math.round(index) * strides[d];
    }
    offsets[dimension] = indices;
  }
  return offsets;
}

function projectAligned(
  output: Uint8Array | Uint16Array,
  source: Source,
  [x, y, z]: Int32Array[]
) {
  const { data, segmentIndex } = source;
  let start = 0;
  let end = x.length;
  while (start < end && x[start] < 0) start++;
  while (end > start && x[end - 1] < 0) end--;
  if (start === end) return;
  for (let k = 0; k < z.length; k++) {
    if (z[k] < 0) {
      continue;
    }
    for (let j = 0; j < y.length; j++) {
      if (y[j] < 0) {
        continue;
      }
      const row = z[k] + y[j];
      const dest = (k * y.length + j) * x.length;
      for (let i = start; i < end; i++) {
        if (x[i] >= 0 && data[row + x[i]] > 0) {
          output[dest + i] = segmentIndex;
        }
      }
    }
  }
}

// Equivalent to Math.round for nonnegative, in-bounds voxel indices.
// Handle [0, 0.5) separately: adding 0.5 to the double just below 0.5
// would round up to 1 before truncation.
function nearest(value: number) {
  return value < 0.5 ? 0 : Math.trunc(value + 0.5);
}

// On a rotated target, an axis-aligned source still has a useful bound.
// Each source index depends monotonically on one world coordinate. The
// float-rounded position callback preserves that ordering in each target
// dimension. Only skip a block if all eight corners miss on the same side.
// Retain the exact per-voxel conversion for every remaining sample.
function projectVolume(
  output: Uint8Array | Uint16Array,
  target,
  source: Source,
  volume,
  position: ReturnType<typeof createPositionCallback>,
  aligned: boolean
) {
  const [width, height, depth] = target.dimensions;
  const {
    dimensions: [nx, ny, nz],
    data,
    segmentIndex,
  } = source;
  const ijk = [0, 0, 0];
  const continuous: [number, number, number] = [0, 0, 0];
  function sample(i: number, j: number, k: number) {
    ijk[0] = i;
    ijk[1] = j;
    ijk[2] = k;
    return volume.worldToIndex(position(ijk), continuous);
  }
  function outside(
    i: number,
    j: number,
    k: number,
    ex: number,
    ey: number,
    ez: number
  ) {
    let common = 63;
    for (let corner = 0; corner < 8 && common; corner++) {
      const [x, y, z] = sample(
        corner & 1 ? ex - 1 : i,
        corner & 2 ? ey - 1 : j,
        corner & 4 ? ez - 1 : k
      );
      common &=
        (x < 0 ? 1 : x > nx - 1 ? 2 : 0) |
        (y < 0 ? 4 : y > ny - 1 ? 8 : 0) |
        (z < 0 ? 16 : z > nz - 1 ? 32 : 0);
    }
    return common !== 0;
  }
  // Identity source directions have a diagonal inverse. Use the matrix
  // computed by VTK, including its homogeneous divisor (not always 1).
  const inverse = volume.getWorldToIndex();
  const sx = inverse[0],
    sy = inverse[5],
    sz = inverse[10];
  const tx = inverse[12],
    ty = inverse[13],
    tz = inverse[14],
    w = inverse[15] || 1;
  const block = aligned ? 16 : Math.max(width, height, depth);
  for (let k = 0; k < depth; k += block) {
    const ez = Math.min(depth, k + block);
    for (let j = 0; j < height; j += block) {
      const ey = Math.min(height, j + block);
      for (let i = 0; i < width; i += block) {
        const ex = Math.min(width, i + block);
        if (aligned && outside(i, j, k, ex, ey, ez)) continue;
        for (let z0 = k; z0 < ez; z0++) {
          ijk[2] = z0;
          for (let y0 = j; y0 < ey; y0++) {
            ijk[1] = y0;
            let dest = (z0 * height + y0) * width + i;
            for (let x0 = i; x0 < ex; x0++, dest++) {
              ijk[0] = x0;
              const p = position(ijk);
              if (!aligned) volume.worldToIndex(p, continuous);
              const x = aligned ? (sx * p[0] + tx) / w : continuous[0];
              const y = aligned ? (sy * p[1] + ty) / w : continuous[1];
              const z = aligned ? (sz * p[2] + tz) / w : continuous[2];
              if (
                x >= 0 &&
                y >= 0 &&
                z >= 0 &&
                x <= nx - 1 &&
                y <= ny - 1 &&
                z <= nz - 1 &&
                data[nearest(x) + nx * (nearest(y) + ny * nearest(z))] > 0
              )
                output[dest] = segmentIndex;
            }
          }
        }
      }
    }
  }
}

// Convert and consume one mask at a time. A native surface generates a
// private grid, which can be far larger than the destination volume.
export function createLabelmapMerger(
  grid,
  ArrayType: Uint8ArrayConstructor | Uint16ArrayConstructor = Uint8Array
) {
  const target = createGrid(grid);
  const axes = getAxes(target);
  const [width, height, depth] = grid.dimensions;
  const output = new ArrayType(width * height * depth);
  let position: ReturnType<typeof createPositionCallback>;
  function project(source: Source) {
    if (!source?.data || !source.dimensions) {
      throw new Error('Surface conversion returned an incomplete labelmap');
    }
    if (!source.data.length && source.dimensions.every((n) => n === 0)) return;
    const [x, y, z] = source.dimensions;
    if (!source.data.length || source.data.length !== x * y * z) {
      throw new RangeError('Surface labelmap length does not match its grid');
    }
    const volume = createGrid(source);
    const { dimensions, direction } = source;
    const aligned = direction.every((v, i) => v === (i % 4 === 0 ? 1 : 0));
    if (axes && aligned) {
      projectAligned(
        output,
        source,
        projectedOffsets(axes, volume, dimensions)
      );
      return;
    }

    position ??= createPositionCallback(target);
    projectVolume(output, grid, source, volume, position, aligned);
  }
  return { output, project };
}

export function mergeLabelmaps<T>(
  grid,
  sources: T[],
  convert: (source: T) => Source
) {
  const { output, project } = createLabelmapMerger(grid);
  // First segment wins overlaps, even if its label is zero.
  for (let n = sources.length - 1; n >= 0; n--) {
    project(convert(sources[n]));
  }
  return output;
}
