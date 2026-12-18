// Differential checks against the frozen ICR 0.4.0 module in ./reference.
// Compare the actual release module against ICR, including the order and bits
// of the returned typed arrays. Never generate expected values from the port.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import createModule from '@cornerstonejs/polyseg-wasm/js';
import { original, sha } from './reference/frozen.mjs';
import { identity, rings } from './fixtures/rings.mjs';

async function referenceAsset(name) {
  const bytes = gunzipSync(
    await readFile(new URL('./reference/' + name + '.gz', import.meta.url))
  );
  assert.equal(sha(bytes), original.module[name]);
  return bytes;
}

const launcher = await referenceAsset('ICRPolySeg.js');
const { default: createOriginal } = await import(
  'data:text/javascript;base64,' + launcher.toString('base64')
);
const reference = await createOriginal({
  wasmBinary: await referenceAsset('ICRPolySeg.wasm'),
  locateFile: (file) => file,
});
const candidate = await createModule({
  wasmBinary: await readFile(
    new URL(import.meta.resolve('@cornerstonejs/polyseg-wasm/wasm'))
  ),
});

function compare(name, id, ...args) {
  const expected = reference[name](...args);
  const actual = candidate[name](...args);
  assert.deepEqual(Object.keys(actual), Object.keys(expected));
  for (const key of Object.keys(expected)) {
    const description = name + ' ' + id + ' ' + key;
    assert.equal(
      actual[key]?.constructor,
      expected[key]?.constructor,
      description
    );
    if (expected[key] !== undefined) {
      assert.equal(sha(actual[key]), sha(expected[key]), description);
    }
  }
  return actual;
}

function sequence(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

test('keeps ICR label order, volume edges, normalization and smoothing', () => {
  const next = sequence(87649321);
  const types = [
    Uint8Array,
    Uint16Array,
    Uint8Array,
    Uint16Array,
    Uint8Array,
    Uint8Array,
    Int16Array,
    Float32Array,
  ];
  for (let i = 0; i < 240; i++) {
    const dims = Array.from({ length: 3 }, () => 3 + Math.floor(23 * next()));
    const [nx, ny, nz] = dims;
    const ArrayType = types[i % types.length];
    const data = new ArrayType(8 + nx * ny * nz).subarray(8);
    const label = ArrayType === Uint16Array ? 1025 : 7;
    for (let j = 0; j < 10 + (i % 80); j++) {
      let x = Math.floor(nx * next()),
        y = Math.floor(ny * next()),
        z = Math.floor(nz * next());
      if (i % 2) {
        x >>= 1;
        y >>= 1;
        z >>= 1;
      }
      data[x + nx * (y + ny * z)] = j % 4 === 0 ? 2 : label;
    }
    const requests = [
      [label],
      [2, label],
      [label, 2],
      [label, 3, 2, label],
      [2, 2, 2],
      [0, 2],
      [258],
      [65538],
      [-1],
      [0],
      [3, label],
      [label, 1],
    ];
    const saved = data.slice();
    compare(
      'convertLabelmapToSurface',
      i,
      data,
      dims,
      [0.3125 + next(), 1.6 + next(), 2.3],
      identity,
      [next() * 500, -200.2, -2.48],
      requests[i % requests.length]
    );
    assert.deepEqual(data, saved);
  }
});

test('keeps ICR triangulation across branches, winding changes and uneven point counts', () => {
  const next = sequence(98249);
  for (let i = 0; i < 64; i++) {
    const points = [],
      counts = [];
    const planes = 2 + Math.floor(6 * next());
    for (let p = 0; p < planes; p++) {
      const branches = i % 4 === 0 && p % 2 === 1 ? 2 : 1;
      for (let u = 0; u < branches; u++) {
        const size = 5 + Math.floor(113 * next());
        const r = (branches === 1 ? 8 : 3) + next() * 0.6;
        const start = 2 * Math.PI * next();
        const flip = (i + p + u) % 2 ? -1 : 1;
        counts.push(size);
        for (let v = 0; v < size; v++) {
          const angle = start + (flip * v * 2 * Math.PI) / size;
          points.push(
            (branches === 1 ? 0 : (u * 2 - 1) * 4) + r * Math.cos(angle),
            (0.85 * r + next() * 0.15) * Math.sin(angle),
            2 * p
          );
        }
      }
    }
    const surface = compare(
      'convertContourRoiToSurface',
      i,
      new Float32Array(points),
      counts
    );
    compare('convertContourRoiToRibbon', i, points, counts);
    if (i < 4)
      compare(
        'convertSurfaceToLabelmap',
        i,
        surface.points,
        surface.polys,
        [10, 10, 10],
        [1, 1, 1],
        identity,
        [0, 0, 0]
      );
  }
});

test('keeps seams when a large ring lies between two small ones', () => {
  // Keep the neighbours small so the original quadratic solver can run.
  const small = rings({ slices: 3, density: 80 }).points;
  for (const count of [4095, 4096, 4097, 20000]) {
    const middle = rings({ slices: 2, density: count }).points.subarray(
      count * 3
    );
    const points = new Float32Array(3 * (160 + count));
    points.set(small.subarray(0, 240));
    points.set(middle, 240);
    points.set(small.subarray(480), 240 + middle.length);
    compare('convertContourRoiToSurface', count, points, [80, count, 80]);
  }
});

test('keeps encounter order when several contours split and rejoin', () => {
  const points = [],
    counts = [];
  for (const z of [0, 2, 4]) {
    const branches = z === 2 ? 4 : 1;
    for (let i = 0; i < branches; i++) {
      const size = branches === 1 ? 96 : 24;
      const radius = branches === 1 ? 12 : 3;
      const dx = branches === 1 ? 0 : i % 2 ? 5 : -5;
      const dy = branches === 1 ? 0 : i < 2 ? 5 : -5;
      counts.push(size);
      for (let k = 0; k < size; k++) {
        const a = (k * 2 * Math.PI) / size;
        points.push(dx + radius * Math.cos(a), dy + radius * Math.sin(a), z);
      }
    }
  }
  compare(
    'convertContourRoiToSurface',
    'four branches',
    new Float32Array(points),
    counts
  );
});

test('keeps coincident keyholes and equal-distance ties', () => {
  const outer = [
    [0, 0],
    [12, 0],
    [12, 12],
    [0, 12],
    [0, 6],
  ];
  const hole = [
    [3, 6],
    [3, 9],
    [9, 9],
    [9, 3],
    [3, 3],
    [3, 6],
  ];
  for (const gap of [0, 0.0005, 0.002]) {
    const ring = [...outer, ...hole, [0, 6 + gap]];
    const points = [0, 2, 4].flatMap((z) =>
      ring.flatMap(([x, y]) => [x, y, z])
    );
    const counts = [ring.length, ring.length, ring.length];
    compare('convertContourRoiToSurface', gap, points, counts);
    compare('convertContourRoiToRibbon', gap, points, counts);
  }
});

test('matches all 256 marching-cubes corner configurations', () => {
  for (let mask = 0; mask < 256; mask++) {
    compare(
      'convertLabelmapToSurface',
      'cube ' + mask,
      Uint8Array.from({ length: 8 }, (_, i) => (mask >>> i) & 1),
      [2, 2, 2],
      [1, 1, 1],
      identity,
      [0, 0, 0],
      [1]
    );
  }
});

test('preserves absolute IJK at word, row, slab and typed view boundaries', () => {
  for (const width of [31, 32, 33, 63, 64, 65, 257]) {
    const height = width === 257 ? 257 : 9;
    const depth = width === 257 ? 17 : 5;
    const length = width * height * depth;
    for (const Type of [Uint8Array, Uint16Array]) {
      const max = Type === Uint16Array ? 65535 : 255;
      const input = new Type(length + 17).fill(max);
      const data = input.subarray(7, 7 + length);
      data.fill(0);
      // Keep separated points across the full X extent, including the last
      // partial word. Use two adjacent rows on each side of each slab edge.
      const slab = Math.floor(2 ** 20 / Type.BYTES_PER_ELEMENT / width);
      for (let start = 0; start < height * depth; start += slab) {
        for (
          let row = Math.max(0, start - 2);
          row < Math.min(height * depth, start + 2);
          row++
        ) {
          for (const x of [0, 1, 30, 31, 32, 62, 63, 64, width - 1]) {
            if (x < width) data[width * row + x] = (row + x) % 3 ? max : 2;
          }
        }
      }
      data[length - 1] = max;
      compare(
        'convertLabelmapToSurface',
        Type.name + ' width ' + width,
        data,
        [width, height, depth],
        [0.31, 0.875, 2.78],
        identity,
        [-400.1234, 12.34, -5.43],
        [2, max]
      );
    }
  }
});

test('keeps ICR stencils for open, non-manifold and repeated triangles', () => {
  const points = new Float32Array([
    -1, 1, -1, -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, 1, -1, -1, 1, 1, -1, 1,
    1, 1, 1,
  ]);
  const faces = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [6, 7, 4],
    [0, 5, 4],
    [0, 1, 5],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];
  const variants = [
    faces,
    faces.filter((_, i) => i !== 7),
    [...faces, [1, 2, 5]],
    [...faces, [3, 3, 6]],
    faces.map((face, i) => (i === 6 ? [1, 6, 2] : face)),
  ];
  for (const [i, triangles] of variants.entries()) {
    compare(
      'convertSurfaceToLabelmap',
      'cube variant ' + i,
      points,
      Uint32Array.from(triangles.flatMap((ids) => [3, ...ids])),
      [64, 64, 64],
      [1, 1, 1],
      identity,
      [0, 0, 0]
    );
  }
});

test('reuses a private SIMD kernel when supported and preserves scalar results without it', async () => {
  const binary = await readFile(
    new URL(import.meta.resolve('@cornerstonejs/polyseg-wasm/wasm'))
  );
  const input = new Uint8Array(37 * 17 * 11);
  const next = sequence(554433);
  for (let i = 0; i < input.length; i++) {
    input[i] = next() < 0.56 ? 1 : 0;
  }
  const args = [
    input,
    [37, 17, 11],
    [0.71, 0.8, 3],
    identity,
    [-24, 17, 12],
    [1],
  ];
  const expected = reference.convertLabelmapToSurface(...args);
  // A module containing only a () -> v128 function type. Check the host
  // independently so a broken SIMD binary cannot silently pass as scalar.
  const supportsSIMD = WebAssembly.validate(
    Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123])
  );
  for (const forceFallback of [true, false]) {
    const instance = await createModule({ wasmBinary: binary });
    const originalModule = WebAssembly.Module;
    let attempts = 0;
    let compiled = 0;
    try {
      // Intercept only the nested synchronous compile, after the main
      // module has loaded. No changes to the shipped API for testing.
      WebAssembly.Module = new Proxy(originalModule, {
        construct(target, params) {
          attempts++;
          if (forceFallback)
            throw new WebAssembly.CompileError('SIMD unavailable');
          const binary = Reflect.construct(target, params);
          compiled++;
          return binary;
        },
      });
      for (let i = 0; i < 2; i++) {
        const { points, polys } = instance.convertLabelmapToSurface(...args);
        assert.equal(sha(points), sha(expected.points));
        assert.equal(sha(polys), sha(expected.polys));
      }
    } finally {
      WebAssembly.Module = originalModule;
    }
    assert.equal(attempts, 1);
    assert.equal(compiled, supportsSIMD && !forceFallback ? 1 : 0);
  }
});

test('casts signed, floating point and clamped labelmaps exactly as ICR does', () => {
  const samples = [
    0,
    1,
    2,
    -1,
    0.5,
    1.9,
    -1.9,
    42.01,
    42.99,
    254.5,
    255.5,
    256,
    511,
    65535,
    65536,
    2 ** 31,
    2 ** 32 + 1,
    2 ** 32 - 1,
    NaN,
    Infinity,
    -Infinity,
  ];
  const dims = [17, 8, 9];
  const length = dims[0] * dims[1] * dims[2];
  for (const Type of [
    Int8Array,
    Uint8ClampedArray,
    Int16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
  ]) {
    const data = new Type(length + 10).subarray(5);
    for (let i = 0; i < data.length; i++) data[i] = samples[i % samples.length];
    for (const labels of [[0], [1, 42, 255, 65535], [-1, 1], [65536, 0]]) {
      compare(
        'convertLabelmapToSurface',
        Type.name + ' ' + labels,
        data,
        dims,
        [1, 0.25, 2.1],
        identity,
        [-4.2, 0, 61.7],
        labels
      );
    }
  }
});

test('keeps the reference plane fit for axial, nearly axial and tilted contours', () => {
  for (const z of [-0, 0.1, -84.25, 1243.1234]) {
    for (const tilt of [0, 0.00001, 0.125]) {
      const counts = [19, 61, 6, 32];
      const points = counts.flatMap((n, plane) =>
        Array.from({ length: n }, (_, i) => {
          const angle = (2 * Math.PI * i) / n;
          const x = 12 * Math.cos(angle);
          const y = 9 * Math.sin(angle);
          return [8192 + x, -512 + y, z + 3 * plane + tilt * x];
        }).flat()
      );
      compare(
        'convertContourRoiToSurface',
        'z ' + z + ' tilt ' + tilt,
        new Float32Array(points),
        counts
      );
    }
  }
});
