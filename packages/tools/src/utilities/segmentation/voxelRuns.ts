import type { Types } from '@cornerstonejs/core';
import { VoxelReplay } from './voxelReplay';

type Pixels = Types.IVoxelManager<number>;

/** A contiguous edit with the same before/after values needs four integers,
 * even for a full-volume threshold. Sparse changes need no full-volume copy. */
export class VoxelRuns {
  private readonly runs: number[] = [];
  private readonly replay = new VoxelReplay();
  private conflicted = false;

  constructor(private pixels?: Pixels) {}

  /** The layer can be planned first and created later. A helper volume over
   * the same images can also be rebuilt between undo and redo. */
  bind(pixels: Pixels) {
    this.pixels = pixels;
  }

  get empty() {
    return this.runs.length === 0;
  }

  /** The number of voxels. */
  get size() {
    let size = 0;
    for (let n = 0; n < this.runs.length; n += 4)
      size += this.runs[n + 1] - this.runs[n];
    return size;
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

  addRun(start: number, end: number, before: number, after: number) {
    this.runs.push(start, end, before, after);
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

  /** Whether a replay would change a voxel. Stops at the first one. `pixels`
   * tells the values while they are still stored somewhere else. */
  restorable(
    undo: boolean,
    pixels: Pick<Pixels, 'getAtIndex'> = this.pixels
  ): boolean {
    const { replay, runs } = this;
    for (let n = 0; n < runs.length; n += 4) {
      const left = undo ? runs[n + 3] : runs[n + 2];
      for (let index = runs[n]; index < runs[n + 1]; index++)
        if (replay.owns(pixels, index, left, this)) return true;
    }
    return false;
  }

  /** The voxels that a replay would leave to a later change. */
  forEachConflict(undo: boolean, visit: (index: number) => void) {
    this.forEach((index, before, after) => {
      if (!this.replay.owns(this.pixels, index, undo ? after : before, this))
        visit(index);
    });
  }

  /** Take back a write that stopped halfway. */
  revert() {
    this.forEach((index, before, after) => {
      if (this.pixels.getAtIndex(index) === after)
        this.pixels.setAtIndex(index, before);
    });
  }

  apply(undo: boolean, first = false, onConflict?: (index: number) => void) {
    const { pixels, replay, runs } = this;
    let changed = false;
    for (let n = 0; n < runs.length; n += 4) {
      let index = runs[n];
      const end = runs[n + 1],
        before = runs[n + 2],
        after = runs[n + 3];
      // Once a later edit has won a voxel we must keep respecting the
      // permanent exclusions held by replay, even on subsequent Redo.
      if (!this.conflicted && end - index >= 32) {
        const next = fillRows(
          pixels,
          index,
          end,
          undo ? after : before,
          undo ? before : after
        );
        if (next !== index) changed = true;
        index = next;
      }
      for (; index < end; index++) {
        if (first) pixels.setAtIndex(index, after);
        else if (!replay.write(pixels, index, before, after, undo, this)) {
          this.conflicted = true;
          onConflict?.(index);
          continue;
        }
        changed = true;
      }
    }
    return changed;
  }
}

/** Fill only complete, conflict-free spans. Return the first index which
 * needs the normal voxel path (sparse storage, scaling or a later edit).
 * Recording both endpoints of each row updates the exact bounds and dirty
 * slices on both the volume manager and the corresponding image manager. */
function fillRows(
  pixels: Pixels,
  index: number,
  end: number,
  expected: number,
  value: number
) {
  const [width, height] = pixels.dimensions;
  const size = width * height;
  const volume = pixels.getWritableScalarData?.();
  while (index < end) {
    const k = Math.floor(index / size);
    const data = volume ?? pixels._getWritableSlice?.(k);
    const offset = volume ? 0 : k * size;
    const stop = Math.min(end, (k + 1) * size);
    if (!data || data.length < stop - offset) break;
    for (let i = index; i < stop; i++) {
      if (data[i - offset] !== expected) return index;
    }
    while (index < stop) {
      const last = Math.min(index + width - (index % width), stop) - 1;
      pixels.setAtIndex(index, value);
      if (last > index) pixels.setAtIndex(last, value);
      if (last > index + 1) data.fill(value, index - offset + 1, last - offset);
      index = last + 1;
    }
  }
  return index;
}
