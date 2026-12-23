import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { MaskDelta } from '../utilities/segmentation/maskDelta';
import type { VoxelChanges } from '../utilities/segmentation/strokeMarks';
import {
  drawsItsImages,
  sliceOfImage,
} from '../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import { getDynamicLabelmapDimensionGroup } from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';

type Pixels = Types.IVoxelManager<number>;
const { VoxelManager } = utilities;

type Source = { draft: DraftProjection; offset: number };
const layers = new WeakMap<Pixels, Layer>();
let nextOrder = 0;

export function draftPixels(pixels: Pixels) {
  return layers.get(pixels)?.logical ?? pixels;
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
    const shown = ({ color }: DraftProjection, value: number) =>
      render && value === color?.label ? color.key : value;
    const read = (index: number) => {
      let source = this.single ?? this.sourceAt(index);
      // Most voxels have no mark, so look for that first.
      let value = source.draft.changes.get(index + source.offset);
      if (value !== undefined && source.draft.covered(index + source.offset)) {
        // An older pending stroke shows again where a newer one gave up.
        source = this.single ? undefined : this.uncoveredAt(index);
        value = source?.draft.changes.get(index + source.offset);
      }
      return value === undefined
        ? pixels.getAtIndex(index)
        : shown(source.draft, value);
    };
    /** The stored values from voxel `first` on, with the marks over them. */
    const compose = (stored: ArrayLike<number>, first: number) => {
      const Scalar = scalarType();
      const values = new Scalar(stored.length);
      values.set(stored);
      for (const source of this.sources) {
        const { draft, offset } = source;
        const { changes } = draft;
        const from = first + offset;
        if (
          this.single &&
          changes instanceof MaskDelta &&
          !draft.hasCover &&
          !(render && draft.color)
        )
          changes.project(values, from);
        else
          changes.forEach(
            (value, i) => {
              if (!this.single) values[i - from] = read(i - offset);
              else if (!draft.covered(i))
                values[i - from] = shown(draft, value);
            },
            from,
            from + values.length
          );
      }
      return values;
    };
    const view = new VoxelManager<number>(pixels.dimensions, {
      _get: read,
      _getConstructor: scalarType,
      _getScalarData: () => {
        const data = pixels.getWritableScalarData?.();
        if (data) return compose(data, 0);
        const values = new (scalarType())(pixels.getScalarDataLength());
        for (let i = 0; i < values.length; i++) values[i] = read(i);
        return values;
      },
    });
    // The CPU draws one slice of a volume, and never the whole of it.
    const [width, height] = pixels.dimensions;
    view._getSliceView = (slice) => {
      const data = pixels._getWritableSlice?.(slice);
      if (data?.length === width * height)
        return compose(data, slice * width * height);
    };
    return view;
  }

  /** A volume stroke may also feed many cached slice images. Limit each
   * slice to its own offset range, even when building the overlap index. */
  private visit(source: Source, emit: (index: number, value: number) => void) {
    const { offset, draft } = source;
    draft.changes.forEach(
      (value, i) => emit(i - offset, value),
      offset,
      offset + this.pixels.getScalarDataLength()
    );
  }

  /** The top one of several writers, or any one for a voxel without a mark. */
  private sourceAt(index: number) {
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
    return winner ?? this.sources.values().next().value;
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
    const winner = this.uncoveredAt(index, draft);
    return winner
      ? winner.draft.changes.get(index + winner.offset)
      : this.pixels.getAtIndex(index);
  }

  /** The top writer that has not given up the voxel. */
  private uncoveredAt(
    index: number,
    except?: DraftProjection
  ): Source | undefined {
    let winner: Source;
    for (const source of this.sources) {
      if (
        source.draft !== except &&
        source.draft.changes.has(index + source.offset) &&
        !source.draft.covered(index + source.offset) &&
        (!winner || source.draft.above(winner.draft))
      )
        winner = source;
    }
    return winner;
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

type Binding = { layer: Layer; source: Source };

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
  changes: VoxelChanges;
  private pixels: Pixels;
  private volume?: Types.IImageVolume;
  private imageIds: string[];
  private frameSize: number;
  private frameIndex: number;
  private volumePixels?: Pixels;
  private readonly bindings = new Map<Pixels, Binding>();
  /** Where the marks of one slice are drawn. A pointer move adds thousands. */
  private recent?: { slice: number; drawn: Binding[] };
  private readonly dirty = new Set<number>();
  private readonly touched = new Set<number>();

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

  /** Store the marks somewhere else. Only while nothing is drawn. What the
   * proposal takes from other layers has to be found again. */
  place({ pixels, volume, imageId }: Placement, changes: VoxelChanges) {
    this.displaced.length = 0;
    this.recent = undefined;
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

  private bind(pixels: Pixels | undefined, offset: number) {
    if (!pixels) return;
    let binding = this.bindings.get(pixels);
    if (!binding) {
      const layer = layers.get(pixels) ?? new Layer(pixels);
      const source = { draft: this, offset };
      layer.add(source);
      this.bindings.set(pixels, (binding = { layer, source }));
    }
    return binding;
  }

  private slice(z: number) {
    this.touched.add(z);
    this.dirty.add(z);
    if (this.frameIndex !== -1) {
      // Another image of the slice can have a label under the marks.
      if (drawsItsImages(this.volume)) return;
      return this.bind(this.volumePixels, -z * this.frameSize);
    }
    if (!this.imageIds[z]) return;
    const frame = cache.getImage(this.imageIds[z])?.voxelManager as Pixels;
    if (frame !== this.pixels) return this.bind(frame, z * this.frameSize);
  }

  /** Attach a validated mask or a stroke reopened by Undo in one pass. */
  open() {
    for (const part of this.displaced) part.open();
    if (!this.changes.size) return;
    this.bind(this.pixels, 0);
    if (!this.volume) return;
    if (this.frameIndex !== -1) this.slice(this.frameIndex);
    else for (const z of this.changes.slices) this.slice(z);
  }

  changed(index: number) {
    const slice =
      this.frameIndex === -1
        ? Math.floor(index / this.frameSize)
        : this.frameIndex;
    if (this.recent?.slice !== slice)
      this.recent = {
        slice,
        drawn: [
          this.bind(this.pixels, 0),
          this.volume && this.slice(slice),
        ].filter(Boolean),
      };
    for (const { layer, source } of this.recent.drawn)
      layer.changed(source, index - source.offset);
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
    this.recent = undefined;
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
