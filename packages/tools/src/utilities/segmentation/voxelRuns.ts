import type { Types } from '@cornerstonejs/core';
import { createVoxelReplay } from './voxelReplay';

type Pixels = Types.IVoxelManager<number>;

/** A contiguous edit with the same before/after values needs four integers,
 * even for a full-volume threshold. Sparse changes need no full-volume copy. */
export class VoxelRuns {
  private readonly runs: number[] = [];
  private readonly replay = createVoxelReplay();

  constructor(private readonly pixels: Pixels) {}

  get empty() {
    return this.runs.length === 0;
  }

  add(index: number, before: number, after: number) {
    if (before === after) return;
    const runs = this.runs;
    const n = runs.length;
    if (
      n &&
      runs[n - 3] === index &&
      runs[n - 2] === before &&
      runs[n - 1] === after
    ) {
      runs[n - 3]++;
    } else {
      runs.push(index, index + 1, before, after);
    }
  }

  forEach(visit: (index: number, before: number, after: number) => void) {
    for (let n = 0; n < this.runs.length; n += 4) {
      const end = this.runs[n + 1],
        before = this.runs[n + 2],
        after = this.runs[n + 3];
      for (let index = this.runs[n]; index < end; index++)
        visit(index, before, after);
    }
  }

  apply(undo: boolean, first = false, onConflict?: (index: number) => void) {
    const { pixels, replay } = this;
    let changed = false;
    this.forEach((index, before, after) => {
      if (first) {
        pixels.setAtIndex(index, after);
      } else if (!replay(pixels, index, before, after, undo)) {
        onConflict?.(index);
        return;
      }
      changed = true;
    });
    return changed;
  }
}
