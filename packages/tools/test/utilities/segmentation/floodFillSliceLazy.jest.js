import { describe, it, expect, jest } from '@jest/globals';
import { floodFill3dSliceLazy } from '../../../src/utilities/segmentation/floodFillSliceLazy';

const SIZE = 40;

// Uniform volume: every voxel matches, so an unbounded flood fills everything.
const getter = (_x, _y, _z) => 1;
const equals = (val) => val === 1;

describe('floodFill3dSliceLazy budget and shape gate', () => {
  it('fills completely when unconstrained and reports the bounding box', async () => {
    const result = await floodFill3dSliceLazy(getter, [20, 20, 1], {
      width: SIZE,
      height: SIZE,
      depth: 3,
      equals,
      yieldEvery: 0,
    });
    expect(result.truncated).toBe(false);
    expect(result.voxelCount).toBe(SIZE * SIZE * 3);
    expect(result.bbox).toEqual({
      min: [0, 0, 0],
      max: [SIZE - 1, SIZE - 1, 2],
    });
  });

  it('stops and flags truncated when the compute budget is exceeded', async () => {
    const result = await floodFill3dSliceLazy(getter, [20, 20, 1], {
      width: SIZE,
      height: SIZE,
      depth: 3,
      equals,
      yieldEvery: 0,
      maxVoxels: 500,
    });
    expect(result.truncated).toBe(true);
    // It stops promptly after crossing the budget, well short of a full fill.
    expect(result.voxelCount).toBeLessThan(SIZE * SIZE * 3);
  });

  it('stops when shouldContinue rejects the growing region', async () => {
    const seenStats = [];
    const result = await floodFill3dSliceLazy(getter, [20, 20, 1], {
      width: SIZE,
      height: SIZE,
      depth: 3,
      equals,
      yieldEvery: 0,
      validateEvery: 256,
      shouldContinue: (stats) => {
        seenStats.push(stats);
        return stats.voxelCount < 1000;
      },
    });
    expect(result.truncated).toBe(true);
    expect(result.voxelCount).toBeLessThan(SIZE * SIZE * 3);
    expect(seenStats.length).toBeGreaterThan(0);
    // Stats carry a live bounding box for shape checks.
    expect(seenStats[0].bbox.min.length).toBe(3);
    expect(seenStats[0].bbox.max.length).toBe(3);
  });

  it('loads slices through ensureSliceLoaded before reading from them', async () => {
    // Voxels read as unloaded (undefined) until ensureSliceLoaded marks their
    // slice; the fill must request every slice it visits.
    const loaded = new Set();
    const result = await floodFill3dSliceLazy(
      (_x, _y, z) => (loaded.has(z) ? 1 : undefined),
      [20, 20, 1],
      {
        width: SIZE,
        height: SIZE,
        depth: 3,
        equals,
        yieldEvery: 0,
        maxDeltaIJ: 0,
        ensureSliceLoaded: async (z) => {
          loaded.add(z);
        },
      }
    );

    expect(result.truncated).toBe(false);
    // A 1x1 column through all three slices: the seed plus its two through-
    // slice neighbors, each only readable after its slice was loaded.
    expect(result.voxelCount).toBe(3);
    expect([...loaded].sort((a, b) => a - b)).toEqual([0, 1, 2]);
  });

  it('does not truncate a region that ends on its own within the budget', async () => {
    // Planar 5x5 region bounded by maxDeltaIJ.
    const result = await floodFill3dSliceLazy(getter, [20, 20, 1], {
      width: SIZE,
      height: SIZE,
      depth: 3,
      equals,
      yieldEvery: 0,
      planar: true,
      maxDeltaIJ: 2,
      maxVoxels: 25,
      shouldContinue: () => true,
    });
    expect(result.truncated).toBe(false);
    expect(result.voxelCount).toBe(25);
    expect(result.bbox).toEqual({
      min: [18, 18, 1],
      max: [22, 22, 1],
    });
  });

  it.each([
    ['before it began', true, []],
    ['while the first slice loads', false, [1]],
  ])('reads nothing after a cancel %s', async (_, already, loads) => {
    let cancelled = already;
    const loaded = [];
    const read = jest.fn(getter);
    const result = await floodFill3dSliceLazy(read, [20, 20, 1], {
      width: SIZE,
      height: SIZE,
      depth: 3,
      equals,
      isCancelled: () => cancelled,
      ensureSliceLoaded: async (z) => {
        loaded.push(z);
        await Promise.resolve();
        cancelled = true;
      },
    });
    expect(loaded).toEqual(loads);
    expect(read).not.toHaveBeenCalled();
    expect(result).toEqual({
      sliceMasks: new Map(),
      voxelCount: 0,
      truncated: false,
      bbox: null,
    });
  });

  it('stops at the first cancel, also when it is only told once', async () => {
    let loads = 0;
    let told = false;
    const read = jest.fn(getter);
    const { voxelCount } = await floodFill3dSliceLazy(read, [0, 0, 0], {
      width: 3,
      height: 3,
      depth: 1,
      equals,
      yieldEvery: 1,
      ensureSliceLoaded: async () => {
        loads++;
      },
      isCancelled: () => {
        const tell = !told && loads === 4;
        told ||= tell;
        return tell;
      },
    });
    expect(loads).toBe(4);
    expect(read).toHaveBeenCalledTimes(3);
    expect(voxelCount).toBe(3);
  });

  it('does not read another voxel when cancelled during a timer yield', async () => {
    let cancelled = false;
    const read = jest.fn(getter);
    const pending = floodFill3dSliceLazy(read, [0, 0, 0], {
      width: 3,
      height: 1,
      depth: 1,
      equals,
      yieldEvery: 1,
      isCancelled: () => cancelled,
    });
    cancelled = true;
    const result = await pending;
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.voxelCount).toBe(1);
  });
});
