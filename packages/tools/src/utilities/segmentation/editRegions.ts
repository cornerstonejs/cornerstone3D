import { wordsOf } from '@cornerstonejs/core/utilities/byteArray';
import { utilities, type Types } from '@cornerstonejs/core';

/** A regular voxel grid. An image volume is one. */
export type VoxelGrid = {
  dimensions: Types.Point3;
  origin: Types.Point3;
  spacing: Types.Point3;
  direction: Types.Mat3;
  /** Compared with the segmentation when both are known. */
  FrameOfReferenceUID?: string;
};

/** Images of the series in the order of the slices of an input. They name the
 * voxels without a volume: one image, some images of a stack, or images that
 * are no regular grid. In a 4D series they also name the time point. An edit
 * leaves the other images alone, and `set` replaces the shape on these. */
export type ImageGrid = { imageIds: readonly string[] };

/** The voxels that an edit refers to. */
export type SegmentGrid = VoxelGrid | ImageGrid;

/** A binary image of the grid: 1 inside and 0 outside. */
export type SegmentImage = {
  grid: SegmentGrid;
  data: ArrayLike<number>;
  runs?: undefined;
};

/** A part of the grid, for example the area under a brush. The runs are
 * sorted [start, end) pairs of voxel indices that do not overlap. */
export type SegmentStroke = {
  grid: SegmentGrid;
  runs: ArrayLike<number>;
  data?: undefined;
};

/** What the planner lets a region do within one slice. Offsets count from
 * the first voxel of the slice. */
export type Pen = {
  paint(offset: number): void;
  erase(offset: number): void;
  /** Erase the whole slice. The result is the same as with a call of `erase` for
   * each voxel, without its cost for the empty ones. A pen can do without. */
  clear?(): void;
  /** Apply a binary image of the whole slice. The result is the same as with
   * a call for each voxel, without its cost for a large prediction. */
  stamp(image: Uint8Array, operation: SegmentOperation): void;
};

/** The marked voxels of one edit. The planner visits slices in ascending
 * order and can visit a slice again, so a visit has no side effects. */
export type Marks = {
  /** Slices that can hold a mark. Undefined means the entire grid. */
  readonly slices?: ReadonlySet<number>;
  visit(slice: number, pen: Pen): void;
};

export type SegmentOperation = 'add' | 'remove' | 'set';

export function matchesGrid(grid: VoxelGrid, expected: VoxelGrid): boolean {
  const { isEqual } = utilities;
  const uid = grid?.FrameOfReferenceUID;
  return (
    !!grid &&
    (['dimensions', 'origin', 'spacing', 'direction'] as const).every(
      (key) =>
        grid[key]?.length === expected[key].length &&
        isEqual(Array.from(grid[key]), Array.from(expected[key]))
    ) &&
    (!uid ||
      !expected.FrameOfReferenceUID ||
      uid === expected.FrameOfReferenceUID)
  );
}

export { isPlainBytes, wordsOf } from '@cornerstonejs/core/utilities/byteArray';

/** Validate every value before the first write. */
export function binaryImage(
  data: ArrayLike<number>,
  length: number
): Uint8Array {
  if (data?.length !== length)
    throw new RangeError('Result dimensions must match the segment mask');
  const words = wordsOf(data);
  if (words) {
    let used = 0;
    for (let i = 0; i < words.length; i++) used |= words[i];
    if (!(used & 0xfefefefe)) return data as Uint8Array;
  } else {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(length);
    let valid = true;
    for (let i = 0; i < length; i++) {
      const value = data[i];
      if (value !== 0 && value !== 1) valid = false;
      bytes[i] = value;
    }
    if (valid) return bytes;
  }
  throw new RangeError('Expected a binary segment mask');
}

export function imageMarks(
  data: Uint8Array,
  size: number,
  operation: SegmentOperation
): Marks {
  return {
    visit(slice, { stamp }) {
      stamp(data.subarray(slice * size, (slice + 1) * size), operation);
    },
  };
}

export function strokeMarks(
  runs: ArrayLike<number>,
  size: number,
  length: number,
  operation: 'add' | 'remove'
): Marks {
  if (!runs || runs.length % 2)
    throw new RangeError('A stroke needs [start, end) pairs');
  let previous = 0;
  for (let n = 0; n < runs.length; n += 2) {
    const start = runs[n],
      end = runs[n + 1];
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < previous ||
      end <= start ||
      end > length
    )
      throw new RangeError(
        'Stroke runs must be sorted, separate and inside the grid'
      );
    previous = end;
  }
  // The first run that reaches each slice. Runs can span several slices.
  const first = new Map<number, number>();
  for (let n = 0; n < runs.length; n += 2) {
    const last = Math.floor((runs[n + 1] - 1) / size);
    for (let k = Math.floor(runs[n] / size); k <= last; k++)
      if (!first.has(k)) first.set(k, n);
  }
  return {
    slices: new Set(first.keys()),
    visit(slice, { paint, erase }) {
      const mark = operation === 'remove' ? erase : paint;
      const from = slice * size;
      for (let n = first.get(slice); n < runs.length; n += 2) {
        if (runs[n] >= from + size) break;
        const end = Math.min(runs[n + 1], from + size);
        for (let i = Math.max(runs[n], from); i < end; i++) mark(i - from);
      }
    },
  };
}

/** Marks that arrive in any order, such as a draft or a flood fill. */
export function sparseMarks(
  size: number,
  scan: (visit: (index: number, inside: boolean) => void) => void
): Marks {
  // An erase is stored as the complement of its offset.
  const slices = new Map<number, number[]>();
  scan((index, inside) => {
    if (!Number.isSafeInteger(index) || index < 0)
      throw new RangeError('Voxel outside the labelmap');
    const slice = Math.floor(index / size);
    const offset = index - slice * size;
    const marks = slices.get(slice);
    const mark = inside ? offset : ~offset;
    if (marks) marks.push(mark);
    else slices.set(slice, [mark]);
  });
  return {
    slices: new Set(slices.keys()),
    visit(slice, { paint, erase }) {
      for (const mark of slices.get(slice) ?? [])
        if (mark < 0) erase(~mark);
        else paint(mark);
    },
  };
}
