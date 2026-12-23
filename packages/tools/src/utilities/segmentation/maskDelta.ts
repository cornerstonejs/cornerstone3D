import type { Types } from '@cornerstonejs/core';

type Pixels = Types.IVoxelManager<number>;
type Values = Types.PixelDataTypedArray;
type Span = { start: number; end: number; code: number };
type Row = Span | Uint32Array;

// Store one span for filled rows. A fragmented row uses two bits per voxel,
// one for each direction. Each set bit describes exactly one changed voxel,
// including when a label is larger than 255.
export enum MaskCode {
  None,
  Erase,
  Paint,
}
const { Erase: ERASE, Paint: PAINT } = MaskCode;

function expand(width: number, start: number, end: number, code: number) {
  const bits = new Uint32Array(Math.ceil(width / 16));
  for (let x = start; x < end; x++) bits[x >>> 4] |= code << (2 * (x & 15));
  return bits;
}

// Walk set bits in ascending order. The low bit of the position selects
// paint (odd) or erase (even). Row-local offsets also work on large volumes.
function visitBits(
  row: Uint32Array,
  visit: (x: number, paint: boolean) => void
) {
  for (let i = 0; i < row.length; i++) {
    for (let word = row[i]; word; word &= word - 1) {
      const bit = 31 - Math.clz32(word & -word);
      visit(16 * i + (bit >>> 1), (bit & 1) !== 0);
    }
  }
}

/** The voxels that a prediction adds to a segment or takes from it. Brush
 * strokes keep their sparse maps. A prediction owns its rows, never the array
 * returned by the worker. */
export class MaskDelta {
  private rows = new Map<number, Row>();
  readonly slices = new Set<number>();
  size = 0;
  private readonly frame: number;

  constructor(
    readonly width: number,
    height: number,
    readonly label: number
  ) {
    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1
    )
      throw new RangeError('Expected a positive mask width and height');
    this.frame = width * height;
  }

  touches(slice: number) {
    return this.slices.has(slice);
  }

  /** Add the changes of one slice. Slices arrive in ascending order. */
  appendSlice(base: number, codes: ArrayLike<MaskCode>) {
    for (let row = 0; row < codes.length; row += this.width)
      this.appendRow(base + row, codes, row);
  }

  private appendRow(base: number, codes: ArrayLike<MaskCode>, offset: number) {
    const { width } = this;
    let x = 0;
    while (x < width && !codes[offset + x]) x++;
    if (x === width) return;
    const start = x;
    let end = x;
    let code = codes[offset + x];
    let mixed: Uint32Array;
    for (; x < width; x++) {
      const next = codes[offset + x];
      if (!next) continue;
      if (!mixed && (x !== end || code !== next))
        mixed = expand(width, start, end, code);
      if (mixed) mixed[x >>> 4] |= next << (2 * (x & 15));
      end = x + 1;
      code = next;
      this.size++;
    }
    this.rows.set(base, mixed ?? { start, end, code });
    this.slices.add(Math.floor(base / this.frame));
  }

  get(index: number) {
    const x = index % this.width;
    const row = this.rows.get(index - x);
    if (!row) return;
    const code =
      row instanceof Uint32Array
        ? (row[x >>> 4] >>> (2 * (x & 15))) & 3
        : x >= row.start && x < row.end
          ? row.code
          : 0;
    if (code) return code === PAINT ? this.label : 0;
  }

  has(index: number) {
    return this.get(index) !== undefined;
  }

  delete(index: number) {
    const x = index % this.width;
    const base = index - x;
    let row = this.rows.get(base);
    if (!row) return;
    if (!(row instanceof Uint32Array)) {
      if (x < row.start || x >= row.end) return;
      row = expand(this.width, row.start, row.end, row.code);
      this.rows.set(base, row);
    }
    const mask = 3 << (2 * (x & 15));
    if (row[x >>> 4] & mask) {
      row[x >>> 4] &= ~mask;
      this.size--;
    }
  }

  /** The same voxels for the label that the segment has on another layer. */
  relabel(label: number): MaskDelta {
    const { width, frame, rows, slices, size } = this;
    const copy = new MaskDelta(width, frame / width, label);
    for (const [base, row] of rows)
      copy.rows.set(base, row instanceof Uint32Array ? row.slice() : row);
    for (const slice of slices) copy.slices.add(slice);
    copy.size = size;
    return copy;
  }

  /** Whether a replay would change a voxel. Stops at the first one. */
  restorable(pixels: Pixels, undo: boolean): boolean {
    const { label } = this;
    for (const [base, row] of this.rows) {
      let found = false;
      const look = (x: number, paint: boolean) => {
        found ||=
          (pixels.getAtIndex(base + x) ?? 0) === (paint === undo ? label : 0);
      };
      if (row instanceof Uint32Array) visitBits(row, look);
      else
        for (let x = row.start; !found && x < row.end; x++)
          look(x, row.code === PAINT);
      if (found) return true;
    }
    return false;
  }

  // A request for a single late slice must not walk all earlier changes.
  private visitRows(
    from: number,
    to: number,
    visit: (base: number, row: Row) => void
  ) {
    if (to - from < this.rows.size * this.width) {
      for (
        let base = from - (from % this.width);
        base < to;
        base += this.width
      ) {
        const row = this.rows.get(base);
        if (row) visit(base, row);
      }
      return;
    }
    for (const [base, row] of this.rows) {
      if (base >= to) break;
      if (base + this.width > from) visit(base, row);
    }
  }

  // Overlay a single prediction onto a private copy of the original pixels.
  // No writes to the source and no per-voxel callback for a contiguous span.
  // An erase only clears the segment itself.
  project(values: Values, from: number) {
    const { label } = this;
    const erase = (i: number) => {
      if (values[i] === label) values[i] = 0;
    };
    this.visitRows(from, from + values.length, (base, row) => {
      const offset = base - from;
      if (row instanceof Uint32Array) {
        visitBits(row, (x, paint) => {
          const i = offset + x;
          if (i < 0 || i >= values.length) return;
          if (paint) values[i] = label;
          else erase(i);
        });
        return;
      }
      const start = Math.max(0, offset + row.start);
      const end = Math.min(values.length, Math.max(0, offset + row.end));
      if (row.code === PAINT) values.fill(label, start, end);
      else for (let i = start; i < end; i++) erase(i);
    });
  }

  forEach(
    visit: (value: number, index: number) => void,
    from = 0,
    to = Infinity
  ) {
    this.visitRows(from, to, (base, row) => {
      if (row instanceof Uint32Array) {
        visitBits(row, (x, paint) => {
          const i = base + x;
          if (i >= from && i < to) visit(paint ? this.label : 0, i);
        });
      } else {
        const value = row.code === PAINT ? this.label : 0;
        const end = Math.min(row.end, to - base);
        for (let x = Math.max(row.start, from - base); x < end; x++)
          visit(value, base + x);
      }
    });
  }

  someIn(slice: number, test: (value: number, index: number) => boolean) {
    const { width, frame, label } = this;
    const first = slice * frame;
    for (let base = first; base < first + frame; base += width) {
      const row = this.rows.get(base);
      if (!row) continue;
      if (!(row instanceof Uint32Array)) {
        const value = row.code === PAINT ? label : 0;
        for (let x = row.start; x < row.end; x++)
          if (test(value, base + x)) return true;
        continue;
      }
      let found = false;
      visitBits(row, (x, paint) => {
        found ||= test(paint ? label : 0, base + x);
      });
      if (found) return true;
    }
    return false;
  }

  /** The fast path can represent only zero <-> label. Leave overlapping
   * labels, protected layers and non-contiguous storage to the normal planner. */
  matches(pixels: Pixels) {
    const volume = pixels.getWritableScalarData?.();
    let data: Values;
    let slice = -1;
    for (const [base, row] of this.rows) {
      const k = Math.floor(base / this.frame);
      if (slice !== k) {
        slice = k;
        data = volume ?? pixels._getWritableSlice?.(k);
        if (
          !data ||
          data.length !== (volume ? pixels.getScalarDataLength() : this.frame)
        )
          return false;
      }
      const offset = volume ? base : base % this.frame;
      if (row instanceof Uint32Array) {
        let matches = true;
        visitBits(row, (x, paint) => {
          if (data[offset + x] !== (paint ? 0 : this.label)) matches = false;
        });
        if (!matches) return false;
      } else {
        const expected = row.code === PAINT ? 0 : this.label;
        if (!matchesSpan(data, offset, row, expected)) return false;
      }
    }
    return !!this.size;
  }

  /** Take back a write that failed in the row `last`. The rows before it hold
   * what the write put there, because it dropped every other voxel. */
  private takeBack(pixels: Pixels, undo: boolean, last: number) {
    for (const [base, row] of this.rows) {
      const restore = (x: number, paint: boolean) => {
        const [from, to] = paint === undo ? [this.label, 0] : [0, this.label];
        if (pixels.getAtIndex(base + x) === to)
          pixels.setAtIndex(base + x, from);
      };
      if (row instanceof Uint32Array) visitBits(row, restore);
      else
        for (let x = row.start; x < row.end; x++)
          restore(x, row.code === PAINT);
      if (base === last) return;
    }
  }

  /** A subsequent edit can win individual voxels during replay. Remove those
   * voxels permanently so neither a reopened preview nor Redo can claim them.
   * Write both ends through the managers for exact dirty slices and bounds.
   * When a write fails, nothing stays. */
  apply(pixels: Pixels, undo: boolean, first: boolean) {
    let at: number;
    try {
      return this.write(pixels, undo, first, (base) => (at = base));
    } catch (error) {
      if (at !== undefined) this.takeBack(pixels, undo, at);
      throw error;
    }
  }

  private write(
    pixels: Pixels,
    undo: boolean,
    first: boolean,
    enter: (base: number) => void
  ) {
    const volume = pixels.getWritableScalarData?.();
    const paint = undo ? 0 : this.label;
    const erase = undo ? this.label : 0;
    let changed = false;
    let data: Values;
    let slice = -1;
    for (const [base, row] of this.rows) {
      enter(base);
      const k = Math.floor(base / this.frame);
      if (slice !== k) {
        slice = k;
        data = volume ?? pixels._getWritableSlice?.(k);
        if (
          data?.length !== (volume ? pixels.getScalarDataLength() : this.frame)
        )
          data = undefined;
      }
      const offset = volume ? base : base % this.frame;
      if (data && !(row instanceof Uint32Array)) {
        const expected = row.code === PAINT ? erase : paint;
        if (first || matchesSpan(data, offset, row, expected)) {
          const value = row.code === PAINT ? paint : erase;
          pixels.setAtIndex(base + row.start, value);
          if (row.end - row.start > 1)
            pixels.setAtIndex(base + row.end - 1, value);
          if (row.end - row.start > 2)
            data.fill(value, offset + row.start + 1, offset + row.end - 1);
          changed = true;
          continue;
        }
      }
      // Unlike the fast span above, a row can have holes or both paint
      // and erase. Keep the rightmost change pending for the manager.
      let started = false,
        last = -1,
        lastValue = 0;
      const write = (x: number, adds: boolean) => {
        const value = adds ? paint : erase;
        if (!first) {
          const old = data
            ? data[offset + x]
            : (pixels.getAtIndex(base + x) ?? 0);
          if (old !== (adds ? erase : paint)) {
            this.delete(base + x);
            return;
          }
        }
        if (!data || !started) {
          pixels.setAtIndex(base + x, value);
          started = true;
        } else {
          if (last >= 0) data[offset + last] = lastValue;
          last = x;
          lastValue = value;
        }
        changed = true;
      };
      if (row instanceof Uint32Array) visitBits(row, write);
      else
        for (let x = row.start; x < row.end; x++) write(x, row.code === PAINT);
      if (last >= 0) pixels.setAtIndex(base + last, lastValue);
    }
    return changed;
  }
}

function matchesSpan(
  data: Values,
  offset: number,
  row: Span,
  expected: number
) {
  for (let i = offset + row.start, end = offset + row.end; i < end; i++)
    if (data[i] !== expected) return false;
  return true;
}
