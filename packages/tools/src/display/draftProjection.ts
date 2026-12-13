import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { getDynamicLabelmapDimensionGroup } from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';

type Pixels = Types.IVoxelManager<number>;
const { VoxelManager } = utilities;

type Source = { draft: DraftProjection; offset: number };
const layers = new WeakMap<Pixels, Layer>();
let nextOrder = 0;

/** One render buffer per sampler, shared by all brush strokes and predictions.
 * A stack and a volume may address the same pixels at different offsets. */
class Layer {
  private sources = new Set<Source>();
  private top = new Map<number, Source>();
  private dispose: () => void;

  constructor(private pixels: Pixels) {
    const read = (index: number) => {
      const source = this.top.get(index);
      if (source?.draft.backgroundOnly && pixels.getAtIndex(index))
        return pixels.getAtIndex(index);
      return (
        source?.draft.changes.get(index + source.offset) ??
        pixels.getAtIndex(index)
      );
    };
    const view = new VoxelManager<number>(pixels.dimensions, {
      _get: read,
      _getConstructor: () => pixels.getConstructor(),
      _getScalarData: () => {
        const Scalar = pixels.getConstructor();
        const values = new Scalar(pixels.getScalarDataLength());
        for (let i = 0; i < values.length; i++) values[i] = read(i);
        return values;
      },
    });
    this.dispose = VoxelManager.setRenderOverlay(pixels, view);
    layers.set(pixels, this);
  }

  add(source: Source) {
    this.sources.add(source);
  }

  owns(draft: DraftProjection, index: number) {
    return this.top.get(index)?.draft === draft;
  }

  changed(source: Source, index: number) {
    const prior = this.top.get(index);
    if (source.draft.changes.has(index + source.offset)) {
      if (!prior || source.draft.above(prior.draft))
        this.top.set(index, source);
    } else if (source === prior) {
      this.reveal(index);
    }
  }

  private reveal(index: number) {
    this.top.delete(index);
    for (const source of this.sources) {
      if (source.draft.changes.has(index + source.offset))
        this.changed(source, index);
    }
  }

  remove(source: Source) {
    this.sources.delete(source);
    if (!this.sources.size) {
      this.dispose();
      layers.delete(this.pixels);
    }
  }

  removeIndex(source: Source, index: number) {
    if (this.sources.size && this.top.get(index) === source) this.reveal(index);
  }
}

/** Only touched slices need to be uploaded. The cached images, scalar arrays,
 * and readers used for measurements and export all keep the original pixels. */
export class DraftProjection {
  readonly order = ++nextOrder;
  backgroundOnly = false;

  above(other: DraftProjection) {
    if (this.backgroundOnly !== other.backgroundOnly)
      return !this.backgroundOnly;
    return this.order >= other.order;
  }
  private readonly bindings = new Map<
    Pixels,
    { layer: Layer; source: Source }
  >();
  private readonly dirty = new Set<number>();
  private readonly imageIds: string[];
  private readonly frameSize: number;
  private readonly frameIndex: number;
  private readonly volumePixels?: Pixels;

  constructor(
    private readonly pixels: Pixels,
    readonly changes: ReadonlyMap<number, number>,
    private readonly volume?: Types.IImageVolume,
    imageId?: string,
    group?: number
  ) {
    const chosen = getDynamicLabelmapDimensionGroup(volume, group);
    this.imageIds = chosen?.imageIds ?? volume?.imageIds ?? [];
    this.volumePixels =
      chosen?.voxelManager ?? (volume?.voxelManager as Pixels);
    this.frameSize = pixels.dimensions[0] * pixels.dimensions[1];
    this.frameIndex =
      this.volumePixels !== pixels && imageId
        ? this.imageIds.indexOf(imageId)
        : -1;
  }

  owns(index: number) {
    return layers.get(this.pixels)?.owns(this, index) ?? false;
  }

  private update(
    pixels: Pixels,
    index: number,
    offset: number,
    remove: boolean
  ) {
    if (!pixels) return;
    let binding = this.bindings.get(pixels);
    if (!binding) {
      if (remove) return;
      const layer = layers.get(pixels) ?? new Layer(pixels);
      const source = { draft: this, offset };
      layer.add(source);
      binding = { layer, source };
      this.bindings.set(pixels, binding);
    }
    const { layer, source } = binding;
    if (remove) layer.removeIndex(source, index - offset);
    else layer.changed(source, index - offset);
  }

  changed(index: number, remove = false) {
    this.update(this.pixels, index, 0, remove);
    if (!this.volume) return;
    const z =
      this.frameIndex === -1
        ? Math.floor(index / this.frameSize)
        : this.frameIndex;
    this.dirty.add(z);
    if (this.frameIndex !== -1) {
      this.update(this.volumePixels, index, -z * this.frameSize, remove);
    } else if (this.imageIds[z]) {
      const frame = cache.getImage(this.imageIds[z])?.voxelManager as Pixels;
      if (frame !== this.pixels)
        this.update(frame, index, z * this.frameSize, remove);
    }
  }

  flush() {
    if (!this.dirty.size || !this.volume?.imageData) return;
    for (const z of this.dirty) this.volume.markFrameTexturesDirty(z);
    this.volume.imageData.modified();
    this.dirty.clear();
  }

  close() {
    for (const { layer, source } of this.bindings.values())
      layer.remove(source);
    for (const index of this.changes.keys()) this.changed(index, true);
    this.bindings.clear();
    this.flush();
  }
}
