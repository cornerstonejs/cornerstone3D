import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { SliceReader } from '@cornerstonejs/core/utilities/VoxelManager';
import { announceSliceEdit } from '@cornerstonejs/core/utilities/sliceEditBridge';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import type { VoxelChanges } from '../utilities/segmentation/strokeMarks';
import {
  drawsItsImages,
  sliceOfImage,
} from '../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import { getDynamicLabelmapDimensionGroup } from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import {
  storedSlice,
  type SliceStore,
} from '../stateManagement/segmentation/labelmapModel/layerSlices';

type Pixels = Types.IVoxelManager<number>;
const { VoxelManager } = utilities;

/** Where locked segments hold the voxels under the marks of a stroke. */
export type LockTest = {
  /** Whether one of them has this voxel. */
  has(index: number): boolean;
  /** The same for one slice, by the offset in it. It reads the slice once, for
   * a pass over many marks. */
  within(slice: number): ((offset: number) => boolean) | undefined;
  /** They hold an erase mark back too. */
  erases: boolean;
};

type Source = { draft: DraftProjection; offset: number };
type SliceReads = Pixels & {
  _getSliceReader?: (slice: number) => SliceReader<number> | null;
};
const layers = new WeakMap<Pixels, Layer>();
let nextOrder = 0;

export function draftPixels(pixels: Pixels) {
  return layers.get(pixels)?.logical ?? pixels;
}

/**
 * One render buffer per sampler, shared by all brush strokes and predictions.
 * A stack and a volume may address the same pixels at different offsets.
 *
 * A mark with a value paints it. A zero takes away what lies under it: the
 * stored value or an older pending one, when it is one that the stroke clears.
 * A mark on a voxel of a locked segment does nothing while the lock is there.
 * So a read always gives what Accept would store now, also after another edit,
 * an application or a lock changed what is under the marks.
 */
class Layer {
  /** From the bottom up, in the order in which Accept applies them. */
  private readonly sources: Source[] = [];
  private dispose: () => void;

  readonly logical: Pixels;

  constructor(private pixels: Pixels) {
    this.logical = this.createView(false);
    this.dispose = VoxelManager.setRenderOverlay(
      pixels,
      this.createView(true),
      this.logical
    );
    layers.set(pixels, this);
  }

  private scalarType(render: boolean) {
    const Scalar = this.pixels.getConstructor();
    if (!render) return Scalar;
    for (const { draft } of this.sources) {
      const key = draft.color?.key;
      if (key > 65535 || (key > 32767 && Scalar === Int16Array))
        return Float32Array;
      if (key > 127 && Scalar === Int8Array) return Int16Array;
      if (key > 255 && (Scalar === Uint8Array || Scalar === Uint8ClampedArray))
        return Uint16Array;
    }
    return Scalar;
  }

  private createView(render: boolean) {
    const { pixels } = this;
    const view = new VoxelManager<number>(pixels.dimensions, {
      _get: (index) => this.valueAt(index, render),
      _getConstructor: () => this.scalarType(render),
      _getScalarData: () => {
        const data = pixels.getWritableScalarData?.();
        if (data) return this.compose(data, 0, render);
        const values = new (this.scalarType(render))(
          pixels.getScalarDataLength()
        );
        for (let i = 0; i < values.length; i++)
          values[i] = this.valueAt(i, render);
        return values;
      },
    });
    // A pane draws one slice of a volume, and never the whole of it.
    const [width, height] = pixels.dimensions;
    const size = width * height;
    view._getSliceView = (slice) => {
      const first = slice * size;
      const data = pixels._getWritableSlice?.(slice);
      if (data?.length !== size) return;
      return this.hasMarks(first, size) ||
        data.constructor !== this.scalarType(render)
        ? this.compose(data, first, render)
        : data;
    };
    // A cut across the slices takes few voxels of each, so it composes none.
    view._getSliceReader = (slice) => {
      const first = slice * size;
      const stored = (pixels as SliceReads)._getSliceReader?.(slice);
      if (stored !== undefined && !this.hasMarks(first, size)) return stored;
      const read: SliceReader<number> = (i, j) =>
        this.valueAt(first + j * width + i, render);
      const runs = stored?.getRuns?.();
      if (runs) {
        // A CPU side view asks for a view of every frame. Only an explicit
        // request for the whole image should ever expand one of them.
        read.copySlice = () => {
          const values = new (this.scalarType(render))(size);
          runs.updateScalarData(values);
          return this.applyMarks(values, first, render);
        };
      }
      return read;
    };
    return view;
  }

  /** One voxel. `except` leaves out the marks of one stroke. */
  valueAt(index: number, render = false, except?: DraftProjection): number {
    const { sources } = this;
    let painted: Source;
    let value: number;
    let erased = false;
    let n = sources.length;
    // Only the marks above the last paint matter.
    while (!painted && n--) {
      const { draft, offset } = sources[n];
      if (draft === except) continue;
      const mark = draft.markAt(index + offset);
      if (mark) {
        painted = sources[n];
        value = mark;
      } else if (mark === 0) erased = true;
    }
    if (!painted) value = this.pixels.getAtIndex(index);
    if (value && erased)
      while (++n < sources.length) {
        const { draft, offset } = sources[n];
        if (
          draft !== except &&
          draft.markAt(index + offset) === 0 &&
          draft.takes(value)
        )
          return 0;
      }
    const color = render && painted?.draft.color;
    return color && value === color.label ? color.key : value;
  }

  /** The stored values from voxel `first` on, with the marks over them. */
  private compose(stored: ArrayLike<number>, first: number, render: boolean) {
    const Scalar = this.scalarType(render);
    const values = new Scalar(stored.length);
    values.set(stored);
    return this.applyMarks(values, first, render);
  }

  private applyMarks(
    values: Types.PixelDataTypedArray,
    first: number,
    render: boolean
  ) {
    /** The labels behind the preview colors so far. */
    const labels = new Map<number, number>();
    for (const { draft, offset } of this.sources) {
      const from = first + offset;
      const { changes, filters } = draft;
      const color = render && draft.color;
      if (changes instanceof MaskDelta && !filters && !color && !labels.size) {
        changes.project(values, from);
        continue;
      }
      draft.forEachMark(
        (mark, i) => {
          const at = i - from;
          if (mark) values[at] = mark === color?.label ? color.key : mark;
          else if (
            values[at] &&
            draft.takes(labels.get(values[at]) ?? values[at])
          )
            values[at] = 0;
        },
        from,
        from + values.length
      );
      if (color) labels.set(color.key, color.label);
    }
    return values;
  }

  /** Whether a stroke has marks in the slice from voxel `first` on. `except`
   * leaves out one stroke. */
  hasMarks(first: number, size: number, except?: DraftProjection) {
    return this.sources.some(
      ({ draft, offset }) =>
        draft !== except && draft.changes.touches((first + offset) / size)
    );
  }

  add(source: Source) {
    const { sources } = this;
    let n = sources.length;
    while (n && sources[n - 1].draft.above(source.draft)) n--;
    sources.splice(n, 0, source);
  }

  isSoleWriter(draft: DraftProjection) {
    return this.sources.length === 1 && this.sources[0].draft === draft;
  }

  remove(source: Source) {
    this.sources.splice(this.sources.indexOf(source), 1);
    if (this.sources.length) return;
    this.dispose();
    layers.delete(this.pixels);
  }
}

type Binding = { layer: Layer; source: Source };

/** Where the marks of a projection are stored. */
export type Placement = {
  pixels: Pixels;
  volume?: Types.IImageVolume;
  /** Set for marks on a single image. */
  imageId?: string;
};

/**
 * The marks of a stroke as another layer sees them: a zero wherever the stroke
 * takes the voxel from the segments there. This is a view, so it follows each
 * mark that comes, goes or gives way to a newer edit.
 */
class Claims implements VoxelChanges {
  /** The slice of the marks, by the slice of the other layer. */
  private readonly own = new Map<number, number>();
  private readonly there = new Map<number, number>();

  constructor(
    private readonly draft: DraftProjection,
    /** Voxels in one slice. */
    private readonly frame: number,
    /** An erase mark takes voxels from every segment too. */
    private readonly everySegment: boolean
  ) {}

  link(slice: number, own: number) {
    this.own.set(slice, own);
    this.there.set(own, slice);
  }

  get size() {
    return this.draft.changes.size;
  }

  get slices() {
    return this.own.keys();
  }

  touches(slice: number) {
    return this.own.has(slice);
  }

  /** The place of a mark on the other layer. */
  placeOf(index: number): number | undefined {
    return this.move(index, this.there);
  }

  private move(index: number, slices: ReadonlyMap<number, number>) {
    const slice = Math.floor(index / this.frame);
    const place = slices.get(slice);
    return place === undefined
      ? undefined
      : index + (place - slice) * this.frame;
  }

  get(index: number) {
    const own = this.move(index, this.own);
    if (own !== undefined && this.counts(this.draft.markAt(own))) return 0;
  }

  has(index: number) {
    return this.get(index) !== undefined;
  }

  private counts(mark: number | undefined) {
    return mark !== undefined && (this.everySegment || mark !== 0);
  }

  forEach(
    visit: (value: number, index: number) => void,
    from = 0,
    to = Infinity
  ) {
    const { draft, frame } = this;
    for (const [slice, own] of this.own) {
      const shift = (slice - own) * frame;
      const first = Math.max(from, slice * frame) - shift;
      const last = Math.min(to, (slice + 1) * frame) - shift;
      if (first >= last) continue;
      draft.forEachMark(
        (mark, index) => {
          if (this.counts(mark)) visit(0, index + shift);
        },
        first,
        last
      );
    }
  }

  someIn(slice: number, test: (value: number, index: number) => boolean) {
    const own = this.own.get(slice);
    if (own === undefined) return false;
    const { draft, frame } = this;
    const shift = (slice - own) * frame;
    const counts = draft.countsIn(own);
    return draft.changes.someIn(
      own,
      (mark, index) =>
        test(0, index + shift) && this.counts(mark) && counts(mark, index)
    );
  }
}

/** Another layer that a stroke takes voxels from. */
type Claimed = { store: SliceStore; claims: Claims; part: DraftProjection };

/** Only touched slices need to be uploaded. The cached images, scalar arrays,
 * and readers used for measurements and export all keep the original pixels. */
export class DraftProjection {
  private order = ++nextOrder;
  color?: { key: number; label: number };
  /** Whether a zero of this stroke clears a stored or an older pending value. */
  takes: (value: number) => boolean = () => true;
  /** Missing without a locked segment. The stroke keeps the marks that a lock
   * holds back, because the lock can go before the decision. */
  locks?: LockTest;
  private manual?: Set<number>;
  private readonly claimed = new Map<Pixels, Claimed>();
  changes: VoxelChanges;
  private pixels: Pixels;
  private volume?: Types.IImageVolume;
  private imageIds: string[];
  private frameSize: number;
  private frameIndex: number;
  private volumePixels?: Pixels;
  private readonly bindings = new Map<Pixels, Binding>();
  /** The slices of the marks that are bound. */
  private readonly attached = new Set<number>();
  /** The last one of them. A pointer move adds thousands of marks. */
  private recent?: number;
  private readonly dirty = new Set<number>();

  constructor(
    placement: Placement,
    changes: VoxelChanges,
    private readonly group?: number,
    private readonly invalidate?: () => void,
    /** A prediction that can still be recomputed stays below manual strokes,
     * whatever their order. */
    readonly beneathStrokes = false
  ) {
    this.place(placement, changes);
  }

  /** Store the marks somewhere else. Only while nothing is drawn. */
  place({ pixels, volume, imageId }: Placement, changes: VoxelChanges) {
    this.changes = changes;
    this.pixels = pixels;
    this.volume = volume;
    const chosen = getDynamicLabelmapDimensionGroup(volume, this.group);
    this.imageIds = chosen?.imageIds ?? volume?.imageIds ?? [];
    this.volumePixels =
      chosen?.voxelManager ?? (volume?.voxelManager as Pixels);
    this.frameSize = pixels.dimensions[0] * pixels.dimensions[1];
    this.frameIndex =
      this.volumePixels !== pixels && imageId
        ? sliceOfImage(this.imageIds, imageId)
        : -1;
    // This volume does not show the image.
    if (this.volumePixels !== pixels && imageId && this.frameIndex < 0)
      this.volume = undefined;
  }

  get hasCover(): boolean {
    return !!this.manual?.size;
  }

  /** A newer stored stroke won this voxel, so the proposal gives it up. */
  covered(index: number): boolean {
    return !!this.manual?.has(index);
  }

  cover(indices: number[], cover: boolean) {
    this.manual ??= new Set();
    for (const i of indices) {
      if (cover) this.manual.add(i);
      else this.manual.delete(i);
      this.dropped(i);
    }
    this.invalidate?.();
  }

  /** Some marks may not count. */
  get filters(): boolean {
    return this.hasCover || !!this.locks;
  }

  /** The mark that counts at this voxel. */
  markAt(index: number): number | undefined {
    const mark = this.changes.get(index);
    if (mark === undefined || this.covered(index)) return;
    const { locks } = this;
    return locks && (mark || locks.erases) && locks.has(index)
      ? undefined
      : mark;
  }

  /** The marks that count, in the order of `changes`. */
  forEachMark(
    visit: (mark: number, index: number) => void,
    from?: number,
    to?: number
  ) {
    const { changes, frameSize } = this;
    if (!this.filters) return changes.forEach(visit, from, to);
    let first = 0;
    let next = 0;
    let counts: ReturnType<typeof this.countsIn>;
    changes.forEach(
      (mark, index) => {
        if (index < first || index >= next) {
          const slice = Math.floor(index / frameSize);
          first = slice * frameSize;
          next = first + frameSize;
          counts = this.countsIn(slice);
        }
        if (counts(mark, index)) visit(mark, index);
      },
      from,
      to
    );
  }

  /** Tells which marks of a slice count, for a pass over many of them. */
  countsIn(slice: number): (mark: number, index: number) => boolean {
    const { hasCover, locks, frameSize } = this;
    const isLocked = locks?.within(slice);
    const first = slice * frameSize;
    return (mark, index) =>
      !(hasCover && this.covered(index)) &&
      !(isLocked?.(index - first) && (mark || locks.erases));
  }

  private markDirty(slice: number) {
    if (this.volume)
      this.dirty.add(this.frameIndex < 0 ? slice : this.frameIndex);
  }

  /**
   * Let the marks of a slice take voxels from another layer. What they take is
   * not recorded. It depends on the voxels there and on the older strokes, and
   * both can change while this one waits.
   */
  claim(
    store: SliceStore,
    slice: number,
    takes: (value: number) => boolean,
    everySegment: boolean
  ) {
    let claimed = this.claimed.get(store.pixels);
    if (!claimed) {
      const { pixels, volume, imageId, single } = store;
      const claims = new Claims(this, this.frameSize, everySegment);
      const part = new DraftProjection(
        { pixels, volume, imageId: single ? imageId : undefined },
        claims,
        this.group,
        undefined,
        this.beneathStrokes
      );
      part.order = this.order;
      part.takes = takes;
      this.claimed.set(pixels, (claimed = { store, claims, part }));
    }
    const { claims, part } = claimed;
    const place = store.offset / this.frameSize;
    claims.link(place, slice);
    part.attach(place);
    part.touchSlice(place);
  }

  /** Where the stroke can take voxels of other segments. */
  get claimedStores(): SliceStore[] {
    return Array.from(this.claimed.values(), ({ store }) => store);
  }

  above(other: DraftProjection) {
    if (this.beneathStrokes !== other.beneathStrokes)
      return !this.beneathStrokes;
    return this.order >= other.order;
  }
  isSoleWriter() {
    return !this.hasCover && !!layers.get(this.pixels)?.isSoleWriter(this);
  }

  /** The value without this draft: an older stroke or the stored voxel. */
  beneath(index: number) {
    return (
      layers.get(this.pixels)?.valueAt(index, false, this) ??
      this.pixels.getAtIndex(index)
    );
  }

  /** Upload a slice of another layer if a mark takes a voxel there now, or
   * may take one of another stroke. */
  private touchSlice(slice: number) {
    if (!this.volume) return;
    const { pixels, frameSize: size } = this;
    const first = slice * size;
    let differs = layers.get(pixels).hasMarks(first, size, this);
    if (!differs) {
      const stored = storedSlice({ pixels, offset: first }, size);
      differs = this.changes.someIn(slice, (_mark, index) => {
        const value = stored[index - first];
        return !!value && this.takes(value);
      });
    }
    if (differs) this.markDirty(slice);
  }

  private bind(pixels: Pixels | undefined, offset: number) {
    if (!pixels || this.bindings.has(pixels)) return;
    const layer = layers.get(pixels) ?? new Layer(pixels);
    const source = { draft: this, offset };
    layer.add(source);
    this.bindings.set(pixels, { layer, source });
  }

  /** Draw the marks of a slice also on the image or the volume that shows the
   * same voxels. */
  private attach(slice: number) {
    if (this.attached.has(slice)) return;
    this.attached.add(slice);
    this.bind(this.pixels, 0);
    if (!this.volume) return;
    if (this.frameIndex !== -1) {
      // Another image of the slice can have a label under the marks.
      if (!drawsItsImages(this.volume))
        this.bind(this.volumePixels, -this.frameIndex * this.frameSize);
      return;
    }
    if (!this.imageIds[slice]) return;
    const frame = cache.getImage(this.imageIds[slice])?.voxelManager as Pixels;
    if (frame !== this.pixels) this.bind(frame, slice * this.frameSize);
  }

  /** Attach a validated mask or a stroke reopened by Undo in one pass. */
  open() {
    if (!this.changes.size) return;
    for (const slice of this.changes.slices) {
      this.attach(slice);
      this.markDirty(slice);
    }
  }

  /** A new mark. */
  changed(index: number) {
    const slice = Math.floor(index / this.frameSize);
    if (this.recent !== slice) {
      this.recent = slice;
      this.attach(slice);
      this.markDirty(slice);
    }
    this.touchOthers(index);
  }

  /** The mark at this voxel is gone, or it counts no longer or again. */
  dropped(index: number) {
    this.markDirty(Math.floor(index / this.frameSize));
    this.touchOthers(index);
  }

  /** Another layer needs an upload only where the mark takes a voxel. */
  private touchOthers(index: number) {
    for (const { claims, part } of this.claimed.values()) {
      const place = part.volume && claims.placeOf(index);
      if (place === undefined) continue;
      const value = part.beneath(place);
      if (value && part.takes(value))
        part.markDirty(Math.floor(place / this.frameSize));
    }
  }

  flush(changedLayers?: Set<string>) {
    this.recent = undefined;
    for (const { part, store } of this.claimed.values()) {
      // A stroke crossing a layer can take voxels from it. A layer made
      // of unplaced images has no volume edits to narrow that decision.
      if (!part.volume || part.dirty.size) changedLayers?.add(store.labelmapId);
      part.flush();
    }
    if (!this.dirty.size) return;
    // The volume can be evicted before the segmentation releases its draft.
    const imageData = this.volume?.imageData;
    if (imageData && !imageData.isDeleted?.())
      announceSliceEdit(this.volume, this.dirty);
    this.dirty.clear();
  }

  close() {
    for (const { part } of this.claimed.values()) {
      for (const slice of part.attached) part.touchSlice(slice);
      part.release();
    }
    for (const slice of this.attached) this.markDirty(slice);
    this.release();
    this.flush();
    this.claimed.clear();
  }

  private release() {
    for (const { layer, source } of this.bindings.values())
      layer.remove(source);
    this.bindings.clear();
    this.attached.clear();
  }
}
