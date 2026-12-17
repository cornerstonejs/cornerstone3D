import { utilities, type Types } from '@cornerstonejs/core';

type Pixels = Types.IVoxelManager<number>;

/**
 * A later edit outside history owns its changed pixels. Once a voxel fails
 * the comparison it stays out of both directions, even if a subsequent edit
 * happens to put its previous value back. Allocate runs only on conflict.
 */
export function createVoxelReplay() {
  const skipped = new WeakMap<
    Pixels,
    InstanceType<typeof utilities.RLEVoxelMap<number>>
  >();
  return (
    pixels: Pixels,
    index: number,
    before: number,
    after: number,
    undo: boolean
  ) => {
    let conflicts = skipped.get(pixels);
    if (conflicts?.get(index)) return false;
    if ((pixels.getAtIndex(index) ?? 0) !== (undo ? after : before)) {
      if (!conflicts) {
        const [width, height, depth] = pixels.dimensions;
        conflicts = new utilities.RLEVoxelMap<number>(width, height, depth);
        skipped.set(pixels, conflicts);
      }
      conflicts.set(index, 1);
      return false;
    }
    pixels.setAtIndex(index, undo ? before : after);
    return true;
  };
}
