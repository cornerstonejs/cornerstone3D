import { utilities, type Types } from '@cornerstonejs/core';

type Pixels = Types.IVoxelManager<number>;
type Skipped = InstanceType<typeof utilities.RLEVoxelMap<number>>;

/**
 * A later edit outside history owns its changed pixels. Once a voxel fails
 * the comparison it stays out of both directions, even if a subsequent edit
 * happens to put its previous value back. Allocate runs only on conflict.
 */
export class VoxelReplay {
  private readonly skipped = new WeakMap<object, Skipped>();

  /** Whether the voxel still holds the value that this step left there. `key`
   * owns the exclusions when the pixels can get a new view. */
  owns(
    pixels: Pick<Pixels, 'getAtIndex'>,
    index: number,
    left: number,
    key: object = pixels
  ) {
    return (
      !this.skipped.get(key)?.get(index) &&
      (pixels.getAtIndex(index) ?? 0) === left
    );
  }

  write(
    pixels: Pixels,
    index: number,
    before: number,
    after: number,
    undo: boolean,
    key: object = pixels
  ): boolean {
    if (this.owns(pixels, index, undo ? after : before, key)) {
      pixels.setAtIndex(index, undo ? before : after);
      return true;
    }
    let skipped = this.skipped.get(key);
    if (!skipped) {
      const [width, height, depth] = pixels.dimensions;
      skipped = new utilities.RLEVoxelMap<number>(width, height, depth);
      this.skipped.set(key, skipped);
    }
    skipped.set(index, 1);
    return false;
  }
}
