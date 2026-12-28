/** The changed voxels of one action: what a pane draws over the stored ones. */
export interface VoxelChanges {
  readonly size: number;
  /** Every slice that has a change, and maybe some that lost theirs. */
  readonly slices: Iterable<number>;
  /** Whether `slices` has this one. */
  touches(slice: number): boolean;
  get(index: number): number | undefined;
  has(index: number): boolean;
  forEach(
    visit: (value: number, index: number) => void,
    from?: number,
    to?: number
  ): void;
  /** Whether the test holds for a change of one slice. Stops at the first. */
  someIn(
    slice: number,
    test: (value: number, index: number) => boolean
  ): boolean;
}

/**
 * The marks of a stroke by voxel. A stroke through many slices is drawn slice
 * by slice at every pointer move, so each slice has a map of its own.
 */
export class StrokeMarks implements VoxelChanges {
  private readonly frames = new Map<number, Map<number, number>>();
  private recent?: { slice: number; marks: Map<number, number> };
  size = 0;

  /** `frame` is the number of voxels in one slice. */
  constructor(private readonly frame: number) {}

  static from(changes: ReadonlyMap<number, number>, frame: number) {
    const marks = new StrokeMarks(frame);
    changes.forEach((value, index) => marks.set(index, value));
    return marks;
  }

  get slices() {
    return this.frames.keys();
  }

  touches(slice: number) {
    return this.frames.has(slice);
  }

  private at(index: number) {
    const slice = Math.floor(index / this.frame);
    if (this.recent?.slice === slice) return this.recent.marks;
    const marks = this.frames.get(slice);
    if (marks) this.recent = { slice, marks };
    return marks;
  }

  get(index: number) {
    return this.at(index)?.get(index);
  }

  has(index: number) {
    return this.at(index)?.has(index) ?? false;
  }

  set(index: number, value: number) {
    let marks = this.at(index);
    if (!marks)
      this.frames.set(Math.floor(index / this.frame), (marks = new Map()));
    const { size } = marks;
    marks.set(index, value);
    this.size += marks.size - size;
  }

  delete(index: number) {
    if (!this.at(index)?.delete(index)) return false;
    this.size--;
    return true;
  }

  forEach(
    visit: (value: number, index: number) => void,
    from = 0,
    to = Infinity
  ) {
    const { frame, frames } = this;
    for (const [slice, marks] of frames) {
      const first = slice * frame;
      if (first >= to || first + frame <= from) continue;
      const whole = first >= from && first + frame <= to;
      for (const [index, value] of marks)
        if (whole || (index >= from && index < to)) visit(value, index);
    }
  }

  someIn(slice: number, test: (value: number, index: number) => boolean) {
    for (const [index, value] of this.frames.get(slice) ?? [])
      if (test(value, index)) return true;
    return false;
  }
}
