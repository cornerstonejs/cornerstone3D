import { describe, expect, it, jest } from '@jest/globals';
import { InterpolationType } from '../src/enums';
import binary from '../src/utilities/resliceWasm.generated';
import {
  createLayerReducer,
  createRowProjector,
  mixFrames,
} from '../src/utilities/sampleVolumeSimd';
import {
  COMBINE_MAXIMUM,
  COMBINE_MINIMUM,
  COMBINE_SUM,
  createRowSampler,
  SINGLE_ROW,
} from '../src/utilities/sampleVolumeRows';
import { sampleVolumeGrid } from '../src/utilities/sampleVolumeGrid';

const hasSimd = globalThis.WebAssembly?.validate(
  Uint8Array.from(atob(binary), (c) => c.charCodeAt(0))
);
const simdTest = hasSimd ? it : it.skip;

function rowFixture(width, rows, slices) {
  const frames = [];
  let reads = 0;
  for (let k = 0; k < slices; k++) {
    const data = Int16Array.from(
      { length: width * rows },
      (_, i) => 100 * k + Math.floor(i / width)
    );
    Object.defineProperty(frames, k, {
      get() {
        reads++;
        return data;
      },
    });
  }
  const projector = createRowProjector(
    [width, rows, slices],
    width,
    0,
    1,
    frames,
    0,
    COMBINE_MAXIMUM
  );
  reads = 0;
  return { projector, reads: () => reads };
}

describe('optional reslice SIMD', () => {
  simdTest.each([Int16Array, Uint16Array, Uint8Array])(
    'folds contiguous %p rows in one read and keeps disjoint rows separate',
    (Type) => {
      const width = 256;
      const capacity = (128 * 1024) / (width * Type.BYTES_PER_ELEMENT);
      const offset = 7;
      const frame = Type.from(
        { length: (capacity + 4) * width },
        (_, i) => ((i * 37 + Math.floor(i / width) * 17) % 65535) - 32768
      );
      let reads = 0;
      const frames = [];
      Object.defineProperty(frames, 0, {
        get() {
          reads++;
          return frame;
        },
      });
      function check(rows, expectedReads, stride = width) {
        const starts = rows.map((row) => row * stride);
        const indices = Int32Array.from(
          [...starts, 0].flatMap((start) => [start, start + stride])
        );
        // The final interpolated layer must stay outside the integer fold.
        const weights = new Float64Array(indices.length);
        weights[2 * rows.length] = 0.25;
        for (const maximum of [true, false]) {
          const reducer = createLayerReducer(
            frames,
            7,
            indices,
            weights,
            rows.length + 1,
            width,
            false,
            maximum
          );
          expect(reducer.layers).toBe(rows.length);
          reads = 0;
          const actual = reducer.reduce(7, offset, width);
          expect(reads).toBe(expectedReads);
          const combine = maximum ? Math.max : Math.min;
          const expected = Type.from({ length: width }, (_, i) =>
            starts.reduce(
              (value, start) => combine(value, frame[offset + start + i]),
              maximum ? -Infinity : Infinity
            )
          );
          expect(actual).toEqual(expected);
        }
      }
      check([3, 2, 4, 1, 5], 1);
      check([2, 3, 1, 4], 1);
      check([1, 2, 4], 3);
      check([1, 2, 2, 4], 4);
      check([1, 2, 3], 3, width + 16);
      const all = Array.from({ length: capacity }, (_, i) => i);
      check(all, 1);
      check([...all, capacity], capacity + 1);
    }
  );

  simdTest('loads the shipped module and reuses its scratch space', () => {
    jest.isolateModules(() => {
      const { vectorRange } = require('../src/utilities/sampleVolumeSimd');
      const values = new Int16Array(65539);
      values[1] = -32768;
      values[65538] = 32767;
      expect(vectorRange(values)).toEqual({ min: -32768, max: 32767 });
      values.fill(-7);
      expect(vectorRange(values)).toEqual({ min: -7, max: -7 });
    });
  });

  simdTest.each([1, -1])(
    'reuses all four source rows of each layer for tilt sign %i',
    (sign) => {
      // The slab moves five rows for each frame. A fixed y + 5*z hash
      // maps every layer to the same four slots in one of these views.
      const width = 128;
      const layers = 8;
      const { projector, reads } = rowFixture(width, 64, 11);
      const starts = new Float64Array(3 * layers);
      for (let layer = 0; layer < layers; layer++) {
        starts[3 * layer + 1] = 45.25 - 5 * layer;
        starts[3 * layer + 2] = sign > 0 ? 1.25 + layer : 9.25 - layer;
      }
      // All eight rows use different weights on the same source voxels.
      const step = [0, 1 / 16, sign / 64];
      for (let row = 0; row < 8; row++) {
        const best = sign > 0 ? 3 * (layers - 1) : 0;
        const expected = starts[best + 1] + 100 * starts[best + 2];
        expect(projector.project(starts, layers, step)).toBe(layers);
        expect(projector.values[0]).toBe(expected);
        expect(projector.values[width - 1]).toBe(expected);
      }
      expect(reads()).toBeLessThanOrEqual(4 * layers);
    }
  );

  simdTest(
    'keeps both layers when a wide row leaves only 16 cache slots',
    () => {
      // The two starts are one row and three frames apart. A stride of -5
      // would put them exactly 16 slots apart, aliasing all four neighbours.
      const { projector, reads } = rowFixture(4096, 4, 5);
      const starts = new Float64Array([0, 2.25, 0.25, 0, 1.25, 3.25]);
      for (let row = 0; row < 8; row++) {
        const best = starts[4] + 100 * starts[5];
        expect(projector.project(starts, 2, [0, 1 / 16, 1 / 64])).toBe(2);
        expect(projector.values[4095]).toBe(best);
      }
      expect(reads()).toBeLessThanOrEqual(8);
    }
  );

  simdTest(
    'uses a pending layer before any of its neighbours are evicted',
    () => {
      // At 4096 columns, rows 16 apart map to the same cache slot.
      // Include partial overlaps, a skipped layer and a nonzero frame origin.
      const width = 4096;
      const frames = [0, 1].map((k) =>
        Int16Array.from(
          { length: width * 22 },
          (_, i) => 100 * k + Math.floor(i / width)
        )
      );
      const slab = createRowProjector(
        [width, 22, 9],
        width,
        0,
        1,
        frames,
        7,
        COMBINE_MAXIMUM
      );
      for (const y of [4, 5, 9, 10, 14, 15, 19]) {
        const starts = new Float64Array([
          0,
          20.25,
          7.75,
          0,
          -2,
          7,
          0,
          y + 0.5,
          7.125,
        ]);
        expect(slab.project(starts, 3, [0, 0, 0])).toBe(2);
        expect(slab.values.every((v) => v === 95.25)).toBe(true);
      }
    }
  );

  simdTest(
    'sums four alternating layers in order and ignores inactive starts',
    () => {
      // The first four samples are 2^60, 1, -2^60 and 1. Grouping samples
      // by interpolation cell would return 2. A pairwise sum would return 0.
      const width = 256;
      const frame = new Float32Array(width * 4).fill(1);
      frame.fill(2 ** 61, 0, width);
      frame.fill(-(2 ** 61), width, 2 * width);
      const slab = createRowProjector(
        [width, 4, 2],
        width,
        0,
        1,
        [frame, frame],
        0,
        COMBINE_SUM
      );
      const starts = new Float64Array([
        0, 0.25, 0.5, 0, 2.5, 0.5, 0, 0.75, 0.5, 0, 2.5, 0.5,
      ]);
      expect(slab.project(starts, 4, [0, 0, 0])).toBe(4);
      expect(slab.values.every((v) => v === 1)).toBe(true);
      const tail = starts.slice(6);
      expect(slab.project(starts, 2, [0, 1, 0.125])).toBe(2);
      expect(slab.values.every((v) => v === 2 ** 60)).toBe(true);
      expect(starts.slice(6)).toEqual(tail);
    }
  );

  simdTest.each([COMBINE_MAXIMUM, COMBINE_MINIMUM, COMBINE_SUM])(
    'restores both flat edges before wider layers in reduction %i',
    (op) => {
      const width = 513;
      const dimensions = [width, 6, 4];
      // Each edge is flat but has a distinct intensity. A late layer
      // introduces detail close to the left edge, then the right edge.
      const frames = Array.from({ length: 4 }, (_, k) =>
        Int16Array.from({ length: width * 6 }, (_, i) => {
          const x = i % width;
          const y = Math.floor(i / width);
          if (x < (y < 4 ? 150 : 30)) return y - 13 * k;
          if (x >= width - (k < 3 ? 120 : 8)) return 110 + k - y;
          return ((i * 37 + 11 * k) % 901) - 450;
        })
      );
      const slab = createRowProjector(
        dimensions,
        width,
        -0.75,
        1,
        frames,
        0,
        op
      );
      const sample = createRowSampler(
        dimensions,
        width,
        -0.75,
        1,
        false,
        0,
        (k) => frames[k]
      );
      const starts = new Float64Array([
        0, 0.1, 0.2, 0, 2.2, 1.3, 0, 0.75, 0.8, 0, 2.7, 1.8, 0, 3.5, 1.25, 0, 1,
        3, 0, 4.25, 2.5,
      ]);
      // Exercise the four-layer group, a pending layer followed by an
      // integral frame, a trailing single layer and reuse on the next row.
      for (const count of [4, 7, 5, 4]) {
        const expected = new Float64Array(width);
        const row = new Float64Array(width);
        for (let at = 0; at < 3 * count; at += 3) {
          sample(starts[at + 1], starts[at + 2], row);
          for (let i = 0; i < width; i++) {
            if (!at) expected[i] = row[i];
            else if (op === COMBINE_SUM) expected[i] += row[i];
            else if (op === COMBINE_MAXIMUM)
              expected[i] = Math.max(expected[i], row[i]);
            else expected[i] = Math.min(expected[i], row[i]);
          }
        }
        expect(slab.project(starts, count, [0, 1 / 32, 0])).toBe(count);
        expect(slab.outside[0]).toBe(1);
        expect(slab.outside.lastIndexOf(1)).toBe(0);
        expect(slab.values.subarray(1)).toEqual(expected.subarray(1));
      }
    }
  );

  simdTest.each([Int16Array, Uint16Array])(
    'keeps double extrema and converts only the final samples of %p planes',
    (Type) => {
      const count = 8194;
      const a = Type.from({ length: count + 3 }, (_, i) => i * 37);
      const b = Type.from(a, (_, i) => 65535 - i * 113);
      const weight = 0.371;
      const expected = Float64Array.from(
        { length: count },
        (_, i) => a[i + 3] * (1 - weight) + b[i + 3] * weight
      );
      for (const Output of [Float32Array, Float64Array, Type]) {
        const storage = new Output(count + 2).fill(7);
        const pixels = storage.subarray(1, count + 1);
        const range = mixFrames(a, b, 3, pixels, weight);
        expect(range).toEqual({
          min: Math.min(...expected),
          max: Math.max(...expected),
        });
        expect(pixels).toEqual(Output.from(expected));
        expect(storage[0]).toBe(7);
        expect(storage[count + 1]).toBe(7);
      }
    }
  );

  simdTest.each([Int16Array, Uint16Array, Float32Array])(
    'expands both halves of each %p vector and the trailing pair',
    (Type) => {
      const width = 258;
      const frame = Type.from({ length: width }, (_, i) => i * 379 - 32768.25);
      const cut = createRowProjector(
        [width, 1, 1],
        width,
        0,
        1,
        [frame],
        0,
        SINGLE_ROW
      );
      const start = new Float64Array(3);
      expect(cut.project(start, 1, [0, 1, 0])).toBe(1);
      expect(cut.values).toEqual(Float32Array.from(frame));
      // The grid advances a clipped row itself.
      expect(cut.project(start, 1, [0, 1, 0])).toBe(0);
      expect(start[1]).toBe(1);
    }
  );

  simdTest.each([Int16Array, Uint16Array])(
    'unpacks both neighbours of shifted %p pixels in either direction',
    (Type) => {
      const bits = [0xffff, 0x1234, 0x8000, 0x7fff, 0, 0xfedc, 0x9123];
      const width = 129;
      const frame = Type.from(
        { length: width + 1 },
        (_, i) => bits[i % bits.length]
      );
      const expected = Float32Array.from(
        { length: width },
        (_, i) => frame[i] * 0.75 + frame[i + 1] * 0.25
      );
      for (const step of [1, -1]) {
        const x = step === 1 ? 0.25 : width - 0.75;
        const cut = createRowProjector(
          [width + 1, 1, 1],
          width,
          x,
          step,
          [frame],
          0,
          SINGLE_ROW
        );
        expect(cut.project(new Float64Array([x, 0, 0]), 1, [0, 0, 0])).toBe(1);
        expect(cut.values).toEqual(
          step === 1 ? expected : expected.slice().reverse()
        );
      }
    }
  );

  simdTest.each([Int16Array, Float32Array])(
    'packs an odd, clipped %p row without rounding its extrema',
    (Type) => {
      const columns = 127;
      const base = Type === Float32Array ? 130000.75 : 30000;
      const frame = Type.from({ length: columns * 2 }, (_, i) => base + i);
      const cut = createRowProjector(
        [columns, 2, 1],
        columns + 2,
        -1,
        1,
        [frame],
        0,
        SINGLE_ROW
      );
      const y = 0.371;
      const expected = Float64Array.from(
        { length: columns },
        (_, x) => frame[x] * (1 - y) + frame[x + columns] * y
      );
      expect(cut.project(new Float64Array([-1, y, 0]), 1, [0, 0, 0])).toBe(1);
      expect(cut.values).toBeInstanceOf(Float32Array);
      expect(cut.values.subarray(cut.left, cut.right)).toEqual(
        Float32Array.from(expected)
      );
      expect(Math.min(cut.range[0], cut.range[1])).toBe(expected[0]);
      expect(Math.max(cut.range[2], cut.range[3])).toBe(expected.at(-1));
    }
  );

  simdTest.each(
    [NaN, Infinity, -Infinity, -0].flatMap((value) => [
      [value, 256, 0],
      [value, 256, 127],
      [value, 257, 256],
      [value, 258, 257],
    ])
  )(
    'leaves layers in place on encountering %p in a row of width %i at column %i',
    (exception, width, column) => {
      const frames = Array.from({ length: 3 }, (_, k) =>
        new Float32Array(width * 4).fill(k + 1.5)
      );
      // Frame 2 has zero weight in the last layer. Its final row is read
      // after a projected pair and a pending third layer. Check complete
      // vectors and the tail of the scan.
      frames[2][width * 3 + column] = exception;
      const projection = createRowProjector(
        [width, 4, 3],
        width,
        0,
        1,
        frames,
        0,
        COMBINE_MAXIMUM
      );
      const starts = new Float64Array([
        0, 0.25, 0.25, 0, 0.5, 0.75, 0, 1, 0.25, 0, 2.25, 1,
      ]);
      const copy = starts.slice();
      expect(projection.project(starts, 4, [0, 0.75, 0.25])).toBeUndefined();
      expect(starts).toEqual(copy);
    }
  );

  simdTest(
    'keeps maximum-width float input clear of the mask, weights and accumulator',
    () => {
      const width = 4096;
      const frames = [0, 1].map((k) =>
        Float32Array.from({ length: width * 2 }, (_, i) => i + 10000 * k)
      );
      const projector = createRowProjector(
        [width, 2, 2],
        width,
        -0.75,
        1,
        frames,
        0,
        COMBINE_MAXIMUM
      );
      // At maximum width each cached row occupies 32 KiB. Starting the
      // accumulator on the same boundary regressed both wide slab benchmarks.
      expect(
        projector.values.byteOffset % projector.values.byteLength
      ).not.toBe(0);
      const start = new Float64Array([0, 0.25, 0.5]);
      expect(projector.project(start, 1, [0, 0, 0])).toBe(1);
      expect(projector.outside[0]).toBe(1);
      expect(projector.outside.lastIndexOf(1)).toBe(0);
      expect(projector.values.subarray(1)).toEqual(
        Float64Array.from(
          { length: width - 1 },
          (_, x) => x + 0.25 + 1024 + 5000
        )
      );
    }
  );

  it('replays a single float cut if a later row has a zero-weight NaN', () => {
    const width = 128;
    const height = 6;
    const size = width * height;
    const data = Float32Array.from({ length: 2 * size }, (_, i) => i + 0.125);
    const pixelData = new Float32Array(size);
    const grid = {
      volume: {
        dimensions: [width, height, 2],
        voxelManager: { getWritableScalarData: () => data },
      },
      width,
      height,
      pixelData,
      startIndex: [0, 0, 0],
      columnStep: [1, 0, 0],
      rowStep: [0, 0.75, 0],
      interpolationType: InterpolationType.LINEAR,
    };
    data[size + 4 * width + 7] = NaN;
    const range = sampleVolumeGrid(grid);
    expect(pixelData[0]).toBe(0.125);
    expect(pixelData[4 * width + 6]).toBeNaN();
    expect(pixelData[4 * width + 7]).toBeNaN();
    expect(pixelData[4 * width + 8]).toBe(3 * width + 8.125);
    expect(range).toEqual({ min: 0.125, max: 3.75 * width + 127.125 });
    data[size + 4 * width + 7] = 0;
    expect(sampleVolumeGrid(grid)).toEqual(range);
    expect(pixelData[4 * width + 7]).toBe(3 * width + 7.125);
  });

  simdTest(
    'copies a contiguous axial region once and reports the range before conversion',
    () => {
      const width = 256,
        height = 17,
        size = width * height;
      const source = new Int16Array(size + 2 * width).fill(9);
      source[0] = -32768;
      source[width] = -1234;
      source[width + size - 1] = 1000;
      source[width + size] = 32767;
      let writes = 0;
      class Output extends Uint8Array {
        set(values, offset) {
          writes++;
          super.set(values, offset);
        }
      }
      const pixelData = new Output(size);
      const range = sampleVolumeGrid({
        volume: {
          dimensions: [width, height + 2, 1],
          voxelManager: { getWritableScalarData: () => source },
        },
        pixelData,
        width,
        height,
        startIndex: [0, 1, 0],
        columnStep: [1, 0, 0],
        rowStep: [0, 1, 0],
      });
      expect(range).toEqual({ min: -1234, max: 1000 });
      expect(Array.from(pixelData)).toEqual(
        Array.from(Uint8Array.from(source.subarray(width, width + size)))
      );
      expect(writes).toBe(1);
    }
  );

  it('preserves signed zero, NaN, rounding and limits on full axial planes', () => {
    const width = 256;
    const height = 16;
    const source = new Float32Array(width * height).fill(12.75);
    const pixelData = new Float32Array(source.length);
    const grid = {
      volume: {
        dimensions: [width, height, 1],
        voxelManager: { getWritableScalarData: () => source },
      },
      width,
      height,
      pixelData,
      startIndex: [0, 0, 0],
      columnStep: [1, 0, 0],
      rowStep: [0, 1, 0],
    };
    source[1] = -0;
    source[width] = 0;
    expect(sampleVolumeGrid(grid)).toEqual({ min: -0, max: 12.75 });
    expect(pixelData[1]).toBe(-0);
    expect(sampleVolumeGrid({ ...grid, round: true })).toEqual({
      min: -0,
      max: 13,
    });
    expect(pixelData[0]).toBe(13);
    source[0] = NaN;
    expect(sampleVolumeGrid(grid)).toEqual({ min: -0, max: 12.75 });
    expect(pixelData[0]).toBeNaN();
    expect(
      sampleVolumeGrid({
        ...grid,
        valueRange: { min: 2, max: 10 },
        outsideValue: -7,
      })
    ).toEqual({ min: -7, max: 10 });
    expect(Array.from(pixelData.subarray(0, 3))).toEqual([-7, 2, 10]);
  });

  it.each([
    ['WebAssembly is unavailable', 0, 0],
    ['compilation is blocked', 1, 0],
    ['instantiation is blocked', 1, 1],
    ['scratch allocation fails', 1, 1],
  ])(
    'keeps pixels and range exact when %s, without retrying',
    (reason, compilations, instances) => {
      // A script policy can fail at either constructor. Exercise both
      // independently of SIMD support in the runtime running the tests.
      const Module = jest.fn(() => {
        if (!instances) throw new Error('Compilation blocked');
      });
      const Instance = jest.fn(() => {
        if (reason === 'scratch allocation fails')
          throw new RangeError('Allocation failed');
        throw new Error('Instantiation blocked');
      });
      const wasm = jest.replaceProperty(
        globalThis,
        'WebAssembly',
        compilations ? { Module, Instance } : undefined
      );
      try {
        jest.isolateModules(checkFallback);
        expect(Module).toHaveBeenCalledTimes(compilations);
        expect(Instance).toHaveBeenCalledTimes(instances);
      } finally {
        wasm.restore();
      }
    }
  );
});

// The first and second frames differ by 11. A tilted cut changes the
// interpolation weight by one half between its two rows.
function checkFallback() {
  const { sampleVolumeGrid } = require('../src/utilities/sampleVolumeGrid');
  const { InterpolationType } = require('../src/enums');
  const {
    mixFrames,
    vectorRange,
  } = require('../src/utilities/sampleVolumeSimd');
  const width = 128;
  const data = Int16Array.from(
    { length: width * 2 },
    (_, i) => 2 * (i % width) - 128 + (i >= width ? 11 : 0)
  );
  const volume = {
    dimensions: [width, 1, 2],
    voxelManager: { getWritableScalarData: () => data },
  };
  for (const weight of [0.125, 0.25]) {
    const pixelData = new Float32Array(width * 2);
    const range = sampleVolumeGrid({
      volume,
      pixelData,
      width,
      height: 2,
      startIndex: [0, 0, weight],
      columnStep: [1, 0, 0],
      rowStep: [0, 0, 0.5],
      interpolationType: InterpolationType.LINEAR,
    });
    const expected = Float32Array.from(
      pixelData,
      (_, i) => data[i % width] + 11 * (weight + (i >= width ? 0.5 : 0))
    );
    expect(pixelData).toEqual(expected);
    expect(range).toEqual({ min: expected[0], max: expected.at(-1) });
  }

  // Other callers share the failed initialization and retain their output.
  const values = new Int16Array(65536);
  const output = new Float32Array(65536).fill(-1);
  expect(vectorRange(values)).toBeUndefined();
  expect(mixFrames(values, values, 0, output, 0.5)).toBeUndefined();
  expect(output[0]).toBe(-1);
}
