import { describe, expect, it, jest } from '@jest/globals';
import binary from '../src/utilities/resliceWasm.generated';

describe('optional reslice SIMD', () => {
  it('loads the shipped module and reuses its scratch space', () => {
    const bytes = Uint8Array.from(atob(binary), (c) => c.charCodeAt(0));
    // A runtime without SIMD can still run the regular sampler tests.
    if (!globalThis.WebAssembly?.validate(bytes)) {
      return;
    }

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
