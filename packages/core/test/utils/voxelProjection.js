// The projection of a slab, computed from the voxels alone, for the tests of
// both render paths. It shares no code with them: a ray through a point of the
// view plane reads the voxels at the plane and at even steps on both sides, up
// to the two faces of the slab, and leaves out what lies outside the volume.

import { cross, dot, unit } from './randomSlabs';

const SAMPLES_PER_VOXEL = 8;

/**
 * @param grid - `dimensions`, `spacing`, `origin`, `direction` (unit axes, one
 *   after the other, that can stand askew) and `scalarData` of a volume
 * @param tolerance - How far beyond a face of the volume, in voxels, a point
 *   still counts as on it
 */
export function createVoxelProjection(grid, tolerance = 0) {
  const { dimensions, spacing, origin, direction, scalarData } = grid;
  const axes = [0, 1, 2].map((a) =>
    Array.from(direction.slice(3 * a, 3 * a + 3))
  );
  const [columns, rows] = dimensions;
  const volume = dot(axes[0], cross(axes[1], axes[2]));
  const rates = axes.map((_, a) =>
    cross(axes[(a + 1) % 3], axes[(a + 2) % 3]).map(
      (x) => x / volume / spacing[a]
    )
  );
  const rateOf = (v) => rates.map((rate) => dot(v, rate));
  const indexOf = (p) => rateOf(p.map((x, a) => x - origin[a]));
  const isInside = (index) =>
    index.every(
      (x, a) => x >= -0.5 - tolerance && x <= dimensions[a] - 0.5 + tolerance
    );

  function read(index, nearest) {
    const at = index.map((x, a) => Math.min(Math.max(x, 0), dimensions[a] - 1));

    if (nearest) {
      const [i, j, k] = at.map(Math.round);

      return scalarData[(k * rows + j) * columns + i];
    }

    const low = at.map(Math.floor);
    let value = 0;

    for (let corner = 0; corner < 8; corner++) {
      let weight = 1;
      const [i, j, k] = low.map((x, a) => {
        const upper = (corner >> a) & 1;
        const part = at[a] - x;

        weight *= upper ? part : 1 - part;

        return Math.min(x + upper, dimensions[a] - 1);
      });

      if (weight) {
        value += weight * scalarData[(k * rows + j) * columns + i];
      }
    }

    return value;
  }

  /** The part of the ray inside the volume and the slab, in mm from the plane. */
  function chordOf(point, normal, thickness) {
    const index = indexOf(point);
    const rate = rateOf(unit(normal));
    let near = -thickness / 2;
    let far = thickness / 2;

    for (let a = 0; a < 3; a++) {
      const low = -0.5 - tolerance - index[a];
      const high = dimensions[a] - 0.5 + tolerance - index[a];

      if (Math.abs(rate[a]) < 1e-9) {
        if (low > 0 || high < 0) {
          return;
        }
      } else {
        near = Math.max(near, Math.min(low / rate[a], high / rate[a]));
        far = Math.min(far, Math.max(low / rate[a], high / rate[a]));
      }
    }

    return near <= far ? [near, far] : undefined;
  }

  /** The values along the ray, or an empty array for a ray that misses. */
  function samplesOf(point, normal, thickness, nearest = false) {
    const chord = chordOf(point, normal, thickness);

    if (!chord) {
      return [];
    }

    const index = indexOf(point);
    const rate = rateOf(unit(normal));
    const at = (t) => index.map((x, a) => x + t * rate[a]);
    const fastest = Math.max(...rate.map(Math.abs));
    const total = rate.reduce((sum, x) => sum + Math.abs(x), 0);
    const oblique = total - fastest > 1e-5 * fastest;
    const step = 1 / (fastest * (oblique ? SAMPLES_PER_VOXEL : 1));
    const half = thickness / 2;
    const distances = [0];

    for (let n = 1; n * step < half - 1e-5 * step; n++) {
      distances.push(-n * step, n * step);
    }

    distances.push(-half, half);

    const positions = distances.map(at).filter(isInside);

    // A ray that clips a corner of the volume between two steps still shows it.
    return (positions.length ? positions : [at((chord[0] + chord[1]) / 2)]).map(
      (position) => read(position, nearest)
    );
  }

  return { chordOf, samplesOf };
}

/** The reductions of the blend modes of a slab. */
export const reduceSamples = {
  max: (samples) => Math.max(...samples),
  min: (samples) => Math.min(...samples),
  mean: (samples) => samples.reduce((a, b) => a + b, 0) / samples.length,
  sum: (samples) => samples.reduce((a, b) => a + b, 0),
};

/**
 * The voxels of a volume of balls in a graded background, so that every ray
 * has a value of its own and no voxel is 0.
 *
 * @param size - The size of the volume in mm
 */
export function ballsPhantom(size, spacing) {
  const dimensions = size.map((mm, a) => Math.round(mm / spacing[a]));
  const [columns, rows, slices] = dimensions;
  const scalarData = new Int16Array(columns * rows * slices);
  const centres = [];

  for (let x = 1 / 8; x < 1; x += 1 / 4) {
    for (let y = 1 / 6; y < 1; y += 1 / 3) {
      for (let z = 1 / 6; z < 1; z += 1 / 3) {
        centres.push([x * size[0], y * size[1], z * size[2]]);
      }
    }
  }

  for (let k = 0, at = 0; k < slices; k++) {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++, at++) {
        const p = [i, j, k].map((x, a) => (x + 0.5) * spacing[a]);
        const ball = centres.findIndex(
          (centre) =>
            Math.hypot(...centre.map((x, a) => x - p[a])) <
            Math.min(...size) / 8
        );

        scalarData[at] =
          ball >= 0
            ? 600 + ((ball * 37) % 11) * 40
            : 200 +
              Math.round(
                (100 * i) / columns + (60 * j) / rows + (40 * k) / slices
              );
      }
    }
  }

  return { dimensions, scalarData };
}
