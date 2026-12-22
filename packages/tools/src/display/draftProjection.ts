import { cache, utilities } from '@cornerstonejs/core';
import type { ReplayStatus } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import type { Types } from '@cornerstonejs/core';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import { getDynamicLabelmapDimensionGroup } from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';

type Pixels = Types.IVoxelManager<number>;
const { VoxelManager } = utilities;

type Source = { draft: DraftProjection; offset: number };
const layers = new WeakMap<Pixels, Layer>();
let nextOrder = 0;

export function draftPixels(pixels: Pixels) {
  return layers.get(pixels)?.logical ?? pixels;
}

// An eraser can cross pending foreground over committed background. The
// voxel history has no write in that case. Keep just those intersections
// until the stroke commits, so cancelling a gesture leaves the draft intact.
const touched = new WeakMap<object, Set<number>>();

export function pendingValue(pixels: Pixels, index: number) {
  return layers.get(pixels)?.logical.getAtIndex(index);
}

export function touchPendingVoxel(memo: object, index: number) {
  let indices = touched.get(memo);
  if (!indices) touched.set(memo, (indices = new Set()));
  indices.add(index);
}

export function discardPendingTouches(memo: object) {
  touched.delete(memo);
}

/** A later committed stroke takes precedence over pending paint and erase.
 * Save only the intersections with existing previews, never a copy of the
 * pending mask. A rejected draft can be collected even while this edit
 * stays in history. Undo only re-exposes the strokes that were pending then. */
export function coverPendingVoxels(
  pixels: Pixels,
  memo: object,
  writes?: Pixels
) {
  const extra = touched.get(memo);
  touched.delete(memo);
  if (extra || writes) return layers.get(pixels)?.cover(writes, extra);
}

function coverageStep(
  covered: { draft: WeakRef<DraftProjection>; indices: number[] }[]
) {
  const set = (cover: boolean) => {
    for (const { draft, indices } of covered)
      draft.deref()?.cover(indices, cover);
  };
  set(true);
  return {
    canRestore: (): ReplayStatus =>
      covered.some(({ draft }) => draft.deref()) || 'superseded',
    undo: () => set(false),
    redo: () => set(true),
  };
}

/** One render buffer per sampler, shared by all brush strokes and predictions.
 * A stack and a volume may address the same pixels at different offsets. */
class Layer {
  private sources = new Set<Source>();
  // Most masks have a single writer. The stroke map already contains
  // everything the renderer needs until two writers share this sampler.
  private single?: Source;
  private top?: Map<number, Source>;
  // A brush on top of a prediction must not expand millions of mask voxels
  // into the sparse stroke index. Keep dense sources separate on overlap.
  private masks?: Set<Source>;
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

  private createView(render: boolean) {
    const { pixels } = this;
    const scalarType = () => {
      const Scalar = pixels.getConstructor();
      if (render) {
        for (const { draft } of this.sources) {
          const key = draft.color?.key;
          if (key > 65535 || (key > 32767 && Scalar === Int16Array))
            return Float32Array;
          if (key > 127 && Scalar === Int8Array) return Int16Array;
          if (
            key > 255 &&
            (Scalar === Uint8Array || Scalar === Uint8ClampedArray)
          )
            return Uint16Array;
        }
      }
      return Scalar;
    };
    const read = (index: number) => {
      const source = this.sourceAt(index);
      const value = source?.draft.changes.get(index + source.offset);
      if (value === undefined) return pixels.getAtIndex(index);
      return render && value === source.draft.color?.label
        ? source.draft.color.key
        : value;
    };
    return new VoxelManager<number>(pixels.dimensions, {
      _get: read,
      _getConstructor: scalarType,
      _getScalarData: () => {
        const Scalar = scalarType();
        const values = new Scalar(pixels.getScalarDataLength());
        const data = pixels.getWritableScalarData?.();
        if (data) {
          values.set(data);
          if (this.single) {
            const { draft, offset } = this.single;
            if (
              draft.changes instanceof MaskDelta &&
              !draft.hasCover &&
              !(render && draft.color)
            ) {
              draft.changes.project(values, offset);
            } else {
              this.visit(this.single, (index, value) => {
                if (!draft.covered(index + offset))
                  values[index] =
                    render && value === draft.color?.label
                      ? draft.color.key
                      : value;
              });
            }
          } else {
            this.masks?.forEach((source) =>
              this.visit(source, (index) => {
                values[index] = read(index);
              })
            );
            for (const index of this.top.keys()) values[index] = read(index);
          }
        } else {
          for (let i = 0; i < values.length; i++) values[i] = read(i);
        }
        return values;
      },
    });
  }

  /** A volume stroke may also feed many cached slice images. Limit each
   * slice to its own offset range, even when building the overlap index. */
  private visit(source: Source, emit: (index: number, value: number) => void) {
    const {
      offset,
      draft: { changes },
    } = source;
    const size = this.pixels.getScalarDataLength();
    if (changes instanceof MaskDelta) {
      changes.forEach(
        (value, i) => emit(i - offset, value),
        offset,
        offset + size
      );
    } else if (size < changes.size) {
      for (let i = 0; i < size; i++) {
        const value = changes.get(i + offset);
        if (value !== undefined) emit(i, value);
      }
    } else {
      for (const [from, value] of changes) {
        const i = from - offset;
        if (i >= 0 && i < size) emit(i, value);
      }
    }
  }

  private sourceAt(index: number) {
    if (this.single) {
      const { draft, offset } = this.single;
      return draft.covered(index + offset) ? undefined : this.single;
    }
    let winner = this.top.get(index);
    if (this.masks) {
      for (const mask of this.masks) {
        if (
          (!winner || mask.draft.above(winner.draft)) &&
          mask.draft.changes.has(index + mask.offset)
        )
          winner = mask;
      }
    }
    if (winner && !winner.draft.covered(index + winner.offset)) return winner;
  }

  cover(writes: Pixels | undefined, extra: Set<number> | undefined) {
    const covered = [];
    for (const { draft, offset } of this.sources) {
      const indices: number[] = [];
      const visit = (index: number) => {
        const i = index + offset;
        if (draft.changes.has(i) && !draft.covered(i)) indices.push(i);
      };
      extra?.forEach(visit);
      writes?.forEach(({ index }) => {
        if (!extra?.has(index)) visit(index);
      });
      if (indices.length) covered.push({ draft: new WeakRef(draft), indices });
    }
    if (covered.length) return coverageStep(covered);
  }

  private index(source: Source) {
    if (source.draft.changes instanceof MaskDelta) {
      (this.masks ??= new Set()).add(source);
    } else this.visit(source, (index) => this.changed(source, index));
  }

  add(source: Source) {
    this.sources.add(source);
    if (this.sources.size === 1) {
      this.single = source;
      return;
    }
    if (this.single) {
      this.top = new Map();
      const first = this.single;
      this.single = undefined;
      this.index(first);
    }
    this.index(source);
  }

  isSoleWriter(draft: DraftProjection) {
    return this.single?.draft === draft;
  }

  /** The value without this draft: an older stroke or the stored voxel. */
  beneath(draft: DraftProjection, index: number) {
    let winner: Source;
    for (const source of this.sources) {
      if (
        source.draft !== draft &&
        source.draft.changes.has(index + source.offset) &&
        !source.draft.covered(index + source.offset) &&
        (!winner || source.draft.above(winner.draft))
      )
        winner = source;
    }
    return winner
      ? winner.draft.changes.get(index + winner.offset)
      : this.pixels.getAtIndex(index);
  }

  changed(source: Source, index: number) {
    if (this.single) return;
    const prior = this.top.get(index);
    if (!prior || source.draft.above(prior.draft)) this.top.set(index, source);
  }

  /** A source gave up one voxel. Reveal the next one down. */
  dropped(source: Source, index: number) {
    if (this.single || this.top.get(index) !== source) return;
    this.top.delete(index);
    for (const remaining of this.sources) {
      if (
        remaining !== source &&
        !(remaining.draft.changes instanceof MaskDelta) &&
        remaining.draft.changes.has(index + remaining.offset)
      )
        this.changed(remaining, index);
    }
  }

  remove(source: Source) {
    this.sources.delete(source);
    if (!this.sources.size) {
      this.dispose();
      layers.delete(this.pixels);
    } else if (this.sources.size === 1) {
      this.single = this.sources.values().next().value;
      this.top = undefined;
      this.masks = undefined;
    } else if (!this.masks?.delete(source)) {
      this.visit(source, (index) => this.dropped(source, index));
    }
  }
}

/** Where the marks of a projection are stored. */
export type Placement = {
  pixels: Pixels;
  volume?: Types.IImageVolume;
  /** Set for marks on a single image. */
  imageId?: string;
};

/** Only touched slices need to be uploaded. The cached images, scalar arrays,
 * and readers used for measurements and export all keep the original pixels. */
export class DraftProjection {
  order = ++nextOrder;
  color?: { key: number; label: number };
  private manual?: Set<number>;
  /** Voxels that this proposal takes from segments on other layers. */
  private readonly displaced: DraftProjection[] = [];
  private owner?: DraftProjection;
  /** Leads from an index of the owner to this layer. */
  shift = 0;
  changes: ReadonlyMap<number, number> | MaskDelta;
  private pixels: Pixels;
  private volume?: Types.IImageVolume;
  private imageIds: string[];
  private frameSize: number;
  private frameIndex: number;
  private volumePixels?: Pixels;
  private readonly bindings = new Map<
    Pixels,
    { layer: Layer; source: Source }
  >();
  private readonly dirty = new Set<number>();
  private readonly touched = new Set<number>();

  constructor(
    placement: Placement,
    changes: ReadonlyMap<number, number> | MaskDelta,
    private readonly group?: number,
    private readonly invalidate?: () => void,
    /** A prediction that can still be recomputed stays below manual strokes,
     * whatever their order. */
    readonly beneathStrokes = false
  ) {
    this.place(placement, changes);
  }

  /** Store the marks somewhere else. Only while nothing is drawn. What the
   * proposal takes from other layers has to be found again. */
  place(
    { pixels, volume, imageId }: Placement,
    changes: ReadonlyMap<number, number> | MaskDelta
  ) {
    this.displaced.length = 0;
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
        ? this.imageIds.indexOf(imageId)
        : -1;
  }

  get hasCover(): boolean {
    return this.owner ? this.owner.hasCover : !!this.manual?.size;
  }

  /** A newer stored stroke won this voxel, so the proposal gives it up. */
  covered(index: number): boolean {
    const { owner } = this;
    return owner
      ? owner.covered(index - this.shift)
      : !!this.manual?.has(index);
  }

  cover(indices: number[], cover: boolean) {
    const { owner } = this;
    if (owner) {
      owner.cover(
        indices.map((i) => i - this.shift),
        cover
      );
      return;
    }
    this.manual ??= new Set();
    for (const i of indices) {
      if (cover) this.manual.add(i);
      else this.manual.delete(i);
      this.markDirty(i);
      for (const part of this.displaced) part.markDirty(i + part.shift);
    }
    this.invalidate?.();
  }

  private markDirty(index: number) {
    if (this.volume)
      this.dirty.add(
        this.frameIndex < 0
          ? Math.floor(index / this.frameSize)
          : this.frameIndex
      );
  }

  /** Show the loss of another segment as long as this proposal holds the
   * same voxel. `shift` leads from this grid to the grid of the other layer. */
  displace(part: DraftProjection, shift: number) {
    part.owner = this;
    part.shift = shift;
    part.order = this.order;
    this.displaced.push(part);
  }

  above(other: DraftProjection) {
    if (this.beneathStrokes !== other.beneathStrokes)
      return !this.beneathStrokes;
    return this.order >= other.order;
  }
  isSoleWriter() {
    return !this.hasCover && !!layers.get(this.pixels)?.isSoleWriter(this);
  }

  beneath(index: number) {
    return (
      layers.get(this.pixels)?.beneath(this, index) ??
      this.pixels.getAtIndex(index)
    );
  }

  private bind(pixels: Pixels, offset: number, index?: number) {
    if (!pixels) return;
    const binding = this.bindings.get(pixels);
    if (binding) {
      if (index !== undefined)
        binding.layer.changed(binding.source, index - offset);
      return;
    }
    const layer = layers.get(pixels) ?? new Layer(pixels);
    const source = { draft: this, offset };
    layer.add(source);
    this.bindings.set(pixels, { layer, source });
  }

  private slice(z: number, index?: number) {
    this.touched.add(z);
    this.dirty.add(z);
    if (this.frameIndex !== -1) {
      this.bind(this.volumePixels, -z * this.frameSize, index);
    } else if (this.imageIds[z]) {
      const frame = cache.getImage(this.imageIds[z])?.voxelManager as Pixels;
      if (frame !== this.pixels) this.bind(frame, z * this.frameSize, index);
    }
  }

  /** Attach a validated mask or a stroke reopened by Undo in one pass. */
  open(slices?: ReadonlySet<number>) {
    for (const part of this.displaced) part.open();
    if (!this.changes.size) return;
    this.bind(this.pixels, 0);
    if (!this.volume) return;
    if (this.frameIndex !== -1) this.slice(this.frameIndex);
    else if (slices) for (const z of slices) this.slice(z);
    else {
      this.changes.forEach((_, index) => {
        const z = Math.floor(index / this.frameSize);
        if (!this.touched.has(z)) this.slice(z);
      });
    }
  }

  changed(index: number) {
    this.bind(this.pixels, 0, index);
    if (this.volume)
      this.slice(
        this.frameIndex === -1
          ? Math.floor(index / this.frameSize)
          : this.frameIndex,
        index
      );
  }

  /** The stroke put this voxel back to what was there before it. */
  dropped(index: number) {
    for (const [pixels, { layer, source }] of this.bindings) {
      const i = index - source.offset;
      if (i >= 0 && i < pixels.getScalarDataLength()) layer.dropped(source, i);
    }
    this.markDirty(index);
  }

  flush() {
    for (const part of this.displaced) part.flush();
    if (!this.dirty.size) return;
    // The volume can be evicted before the segmentation releases its draft.
    const imageData = this.volume?.imageData;
    if (imageData && !imageData.isDeleted?.()) {
      for (const z of this.dirty) this.volume.markFrameTexturesDirty(z);
      imageData.modified();
    }
    this.dirty.clear();
  }

  close() {
    for (const part of this.displaced) part.close();
    for (const { layer, source } of this.bindings.values())
      layer.remove(source);
    for (const z of this.touched) this.dirty.add(z);
    this.touched.clear();
    this.bindings.clear();
    this.flush();
  }
}
