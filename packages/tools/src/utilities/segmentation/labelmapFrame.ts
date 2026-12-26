import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  getLabelmap,
  getLabelmapIds,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  getDynamicLabelmapGroups,
  getLabelmapPixels,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import {
  GridMismatch,
  storedSlice,
  type SliceStore,
} from '../../stateManagement/segmentation/labelmapModel/layerSlices';
import {
  drawsItsImages,
  hasSeveralImagesPerSource,
  mergedSources,
  sliceOfImage,
} from '../../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import {
  forEachLabelmapImageReference,
  getIrregularLabelmapFrames,
  getLabelmapImageIdsForReferencedImageId,
  getReferencedImageIdForImageIndex,
  hasMultipleLabelmapImagesPerReferencedImageId,
} from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { matchingFrames } from '../../stateManagement/segmentation/labelmapModel/matchingFrames';
import type {
  LabelmapLayer,
  SegmentLabelmapBindingState,
} from '../../types/LabelmapTypes';
import type { Segmentation } from '../../types/SegmentationStateTypes';

type Pixels = Types.IVoxelManager<number>;

export { GridMismatch };

export function layerVolume(
  mask: Segmentation,
  layer: LabelmapLayer,
  viewport?: Types.IViewport
): Types.IImageVolume | undefined {
  return (
    getOrCreateDynamicLabelmapVolume(mask, layer) ??
    getOrCreateLabelmapVolume(layer, viewport)
  );
}

function cachedVolume(layer: LabelmapLayer): Types.IImageVolume | undefined {
  const id = layer.volumeId ?? layer.geometryVolumeId;
  return id && cache.getVolume(id);
}

function sameGrid(a: Types.IImageVolume, b: Types.IImageVolume) {
  const { isEqual } = utilities;
  return (
    isEqual(a.dimensions, b.dimensions) &&
    isEqual(a.origin, b.origin) &&
    isEqual(a.spacing, b.spacing) &&
    isEqual(Array.from(a.direction), Array.from(b.direction))
  );
}

/** How the slices of a frame and of other storage belong together. */
export class FrameLink {
  private readonly toFrame?: Map<number, number>;

  constructor(
    private readonly size: number,
    /** From a slice of the frame. Missing when all of them are the same. */
    private readonly fromFrame?: ReadonlyMap<number, number>
  ) {
    if (fromFrame)
      this.toFrame = new Map(
        Array.from(fromFrame, ([slice, place]) => [place, slice])
      );
  }

  /** The slice of the frame, if it has this one. */
  inFrame(slice: number): number | undefined {
    return this.toFrame ? this.toFrame.get(slice) : slice;
  }

  /** The slice of the other storage. */
  outside(slice: number): number | undefined {
    return this.fromFrame ? this.fromFrame.get(slice) : slice;
  }

  /** The voxel of the other storage for one of the frame. */
  voxelOutside(index: number): number | undefined {
    if (!this.fromFrame) return index;
    const slice = Math.floor(index / this.size);
    const place = this.fromFrame.get(slice);
    return place === undefined
      ? undefined
      : index + (place - slice) * this.size;
  }
}

/**
 * The voxels of one time point, or one image without a volume, across every
 * layer that stores a part of them. Voxel indices refer to the grid of the
 * layer that an edit starts from. Another layer can have its own volume,
 * cover fewer images or hold several images for the same source image.
 */
export class LabelmapFrame {
  readonly width: number;
  /** Voxels in one slice. */
  readonly size: number;
  readonly depth: number;
  readonly length: number;
  private readonly layers = new Map<
    string,
    (slice: number) => readonly SliceStore[]
  >();

  constructor(
    private readonly mask: Segmentation,
    readonly labelmapId: string,
    readonly pixels: Pixels,
    private readonly source: {
      volume?: Types.IImageVolume;
      imageId?: string;
      viewport?: Types.IViewport;
    },
    readonly group?: number
  ) {
    const [width, height, depth = 1] = pixels.dimensions;
    this.width = width;
    this.size = width * height;
    this.depth = source.imageId ? 1 : depth;
    this.length = this.size * this.depth;
  }

  get singleImage() {
    return !!this.source.imageId;
  }

  get volume() {
    return this.source.volume;
  }

  /** False after an application replaced the volume or the image. */
  current(): boolean {
    const { volume, imageId } = this.source;
    return imageId
      ? cache.getImage(imageId)?.voxelManager === this.pixels
      : cache.getVolume(volume.volumeId) === volume;
  }

  /** Every place where this layer stores the slice. A sparse layer has none. */
  at(slice: number, labelmapId = this.labelmapId): readonly SliceStore[] {
    let stores = this.layers.get(labelmapId);
    if (!stores)
      this.layers.set(labelmapId, (stores = this.resolve(labelmapId)));
    return stores(slice);
  }

  /** Whether a layer has several images for a slice, in any phase. */
  merges(labelmapId: string) {
    const layer = getLabelmap(this.mask, labelmapId);
    return !!layer && hasSeveralImagesPerSource(layer);
  }

  /** Whether the series has an image here. A phase of a 4D series can miss a
   * slice of the grid, and no other phase stands in for it. */
  has(slice: number) {
    const { imageId, volume } = this.source;
    return !!imageId || !volume?.imageIds?.length || !!this.imageAt(slice);
  }

  /** The source images of the whole layer that this frame is a part of, in
   * every phase. A segment that gets a layer of its own can need all of them. */
  sources(): string[] {
    const sources = new Set<string>();
    this.eachSource((source) => sources.add(source));
    return [...sources];
  }

  /** @internal Goes through `sources` in their order, with the ones that come
   * again. */
  eachSource(visit: (source: string) => void) {
    const { images } = this;
    if (images) forEachLabelmapImageReference(images, visit);
  }

  private get images() {
    const layer = getLabelmap(this.mask, this.labelmapId);
    return layer && imagesOfLayer(layer);
  }

  /**
   * Leads from the voxels of other storage to this frame and back. A brush on a
   * stack draws on one image, while a prediction can cover the volume over the
   * same images, and a layer for some slices has a smaller volume. Undefined
   * when they have no voxel in common.
   */
  linkTo(other: {
    labelmapId?: string;
    pixels: Pixels;
    volume?: Types.IImageVolume;
    imageId?: string;
    group?: number;
  }): FrameLink | undefined {
    const { imageId, pixels, volume, labelmapId, group } = other;
    if (group !== this.group) return;
    const images = imageId
      ? [imageId]
      : (getLabelmapGroupImages(volume, group) ?? volume?.imageIds ?? []);
    /** The slice of the other storage, by the slice of this frame. */
    const slices = new Map<number, number>();
    try {
      for (let slice = 0; slice < this.depth; slice++) {
        for (const store of this.at(slice, labelmapId)) {
          // A volume belongs to the frame only with the same grid.
          if (!store.single && store.pixels === pixels)
            return new FrameLink(this.size);
          const place = images.indexOf(store.imageId);
          if (place >= 0) slices.set(slice, place);
        }
      }
    } catch (error) {
      if (!(error instanceof GridMismatch)) throw error;
    }
    if (slices.size) return new FrameLink(this.size, slices);
  }

  /** Mark the voxels of a slice that hold a segment other than this one. */
  markOthers(
    { labelmapId, labelValue }: SegmentLabelmapBindingState,
    slice: number,
    mask: Uint8Array
  ) {
    for (const id of getLabelmapIds(this.mask)) {
      const own = id === labelmapId ? labelValue : 0;
      for (const store of this.at(slice, id)) {
        const values = storedSlice(store, this.size);
        for (let i = 0; i < this.size; i++)
          if (values[i] && values[i] !== own) mask[i] = 1;
      }
    }
  }

  private imageAt(slice: number, volume = this.source.volume) {
    return (
      this.source.imageId ??
      (getLabelmapGroupImages(volume, this.group) ?? volume?.imageIds)?.[slice]
    );
  }

  private volumeStores(
    labelmapId: string,
    pixels: Pixels,
    volume: Types.IImageVolume
  ) {
    return (slice: number): SliceStore[] => {
      const id = this.imageAt(slice, volume);
      if (this.group && !id) return [];
      if (id && drawsItsImages(volume))
        return (mergedSources(id) ?? [id]).map((source) =>
          this.imageStore(labelmapId, source, volume)
        );
      const image = id && cache.getImage(id)?.voxelManager;
      return [
        {
          labelmapId,
          pixels,
          offset: slice * this.size,
          imageId: id,
          volume,
          current: () =>
            image
              ? cache.getImage(id)?.voxelManager === image
              : cache.getVolume(volume.volumeId) === volume,
        },
      ];
    };
  }

  private imageStore(
    labelmapId: string,
    imageId: string,
    volume?: Types.IImageVolume
  ): SliceStore {
    const pixels = cache.getImage(imageId)?.voxelManager as Pixels;
    if (pixels?.getScalarDataLength() !== this.size) throw new GridMismatch();
    return {
      labelmapId,
      pixels,
      offset: 0,
      imageId,
      single: true,
      volume,
      current: () => cache.getImage(imageId)?.voxelManager === pixels,
    };
  }

  private resolve(labelmapId: string) {
    const { mask, source, group } = this;
    const { volume, imageId, viewport } = source;
    const drawing = (id: string) =>
      volumeShowing(mask, { labelmapId, imageId: id }, group);
    if (labelmapId === this.labelmapId) {
      if (!imageId) return this.volumeStores(labelmapId, this.pixels, volume);
      const stores = [imageId, ...this.imagesBeside(imageId)].map((id) =>
        this.imageStore(labelmapId, id, volume ?? drawing(id))
      );
      return () => stores;
    }
    const layer = getLabelmap(mask, labelmapId);
    if (!layer) return () => [];
    if (!imageId && !hasMultipleLabelmapImagesPerReferencedImageId(layer)) {
      const other = layerVolume(mask, layer, viewport);
      const pixels = getLabelmapPixels(other, group ?? viewport);
      if (pixels && sameGrid(other, volume))
        return this.volumeStores(labelmapId, pixels, other);
    }
    // Pair by source image. The order and the number of images can differ.
    const images = imagesOfLayer(layer);
    if (!images) throw new GridMismatch();
    const known = new Map<number, SliceStore[]>();
    return (slice: number) => {
      let stores = known.get(slice);
      if (!stores) {
        const ids = imageId
          ? matchingFrames(images, {
              imageId,
              viewport,
              sourceLayer: this.images,
            })
          : this.has(slice)
            ? getLabelmapImageIdsForReferencedImageId(
                images,
                this.referenceAt(slice)
              )
            : [];
        stores = ids.map((id) => this.imageStore(labelmapId, id, drawing(id)));
        known.set(slice, stores);
      }
      return stores;
    };
  }

  /** The other mask images of this layer for the same source image. */
  private imagesBeside(imageId: string) {
    const layer = getLabelmap(this.mask, this.labelmapId);
    const index = layer?.imageIds?.indexOf(imageId) ?? -1;
    if (index < 0 || !hasSeveralImagesPerSource(layer)) return [];
    return getLabelmapImageIdsForReferencedImageId(
      layer,
      getReferencedImageIdForImageIndex(layer, index)
    ).filter((id) => id !== imageId);
  }

  /** The source image under a slice. Undefined when this phase has none, or
   * when the mask does not name it. */
  sourceAt(slice: number): string | undefined {
    const id = this.imageAt(slice);
    const layer = getLabelmap(this.mask, this.labelmapId);
    const index = layer?.imageIds?.indexOf(id) ?? -1;
    return index >= 0
      ? getReferencedImageIdForImageIndex(layer, index)
      : id && cache.getImage(id)?.referencedImageId;
  }

  private referenceAt(slice: number) {
    const reference = this.sourceAt(slice);
    if (!reference) throw new GridMismatch();
    return reference;
  }
}

/** The mask images of a layer, in every phase, as a list to pair by source
 * image. Undefined for a volume whose slices have no names. */
export function imagesOfLayer(layer: LabelmapLayer): LabelmapLayer | undefined {
  const irregular = getIrregularLabelmapFrames(layer);
  if (irregular) return irregular;
  if (layer.imageIds?.length) return layer;
  const volume = cachedVolume(layer);
  const groups = getDynamicLabelmapGroups(volume);
  if (!groups.length) return volumeImages(volume, layer.labelmapId);
  return {
    labelmapId: layer.labelmapId,
    storageKind: 'stack',
    imageIds: groups.flatMap(({ imageIds }) => imageIds),
    referencedImageIds: groups.flatMap((group) => group.referencedImageIds),
  };
}

/** The slice of the volume that draws a store, for its textures. Undefined when
 * no volume does. */
export function drawnSlice(
  { single, imageId, volume, offset }: SliceStore,
  { size, group }: Pick<LabelmapFrame, 'size' | 'group'>
): number | undefined {
  if (!single) return offset / size;
  const shown = getLabelmapGroupImages(volume, group) ?? volume?.imageIds;
  const slice = shown ? sliceOfImage(shown, imageId) : -1;
  return slice < 0 ? undefined : slice;
}

/** The image of each slice. A phase can miss one. */
function getLabelmapGroupImages(volume: Types.IImageVolume, group?: number) {
  return group
    ? getDynamicLabelmapDimensionGroup(volume, group)?.imageIds
    : undefined;
}

/** The cached volume that draws a slice of a layer, when there is one. */
export function volumeShowing(
  mask: Segmentation,
  { labelmapId, imageId }: Pick<SliceStore, 'labelmapId' | 'imageId'>,
  group?: number
): Types.IImageVolume | undefined {
  const layer = getLabelmap(mask, labelmapId);
  const volume = layer && cachedVolume(layer);
  if (!imageId) return volume;
  const shown = getLabelmapGroupImages(volume, group) ?? volume?.imageIds;
  return shown && sliceOfImage(shown, imageId) >= 0 ? volume : undefined;
}

/** A layer that names only its volume still has one image per slice. */
function volumeImages(
  volume: Types.IImageVolume | undefined,
  labelmapId: string
): LabelmapLayer | undefined {
  const { imageIds, referencedImageIds } = volume ?? {};
  if (!imageIds?.length || !referencedImageIds?.length) return;
  return { labelmapId, storageKind: 'stack', imageIds, referencedImageIds };
}
