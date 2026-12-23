import { cache, utilities, type Types } from '@cornerstonejs/core';
import {
  getLabelmap,
  getLabelmapIds,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel';
import { getLabelmapPixels } from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { mergedSources } from '../../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import {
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

/** Where one layer stores one slice of a frame. */
export type SliceStore = {
  labelmapId: string;
  pixels: Pixels;
  /** Index of the first voxel of the slice in `pixels`. */
  offset: number;
  /** The image behind the slice. */
  imageId?: string;
  /** Set when `pixels` belongs to that image alone. */
  single?: boolean;
  /** The volume that draws this layer, when it has one. */
  volume?: Types.IImageVolume;
  /** False after an application replaced the pixels behind this slice.
   * A volume over the same images is only a view and may be rebuilt. */
  current(): boolean;
};

/** Segments of one segmentation can be stored on grids that share no voxels. */
export class GridMismatch extends Error {
  constructor() {
    super('The segments under this edit are stored on different voxel grids');
  }
}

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

  /** Every place where this layer stores the slice. A sparse layer has none. */
  at(slice: number, labelmapId = this.labelmapId): readonly SliceStore[] {
    let stores = this.layers.get(labelmapId);
    if (!stores)
      this.layers.set(labelmapId, (stores = this.resolve(labelmapId)));
    return stores(slice);
  }

  /** Whether another layer covers this grid with one volume of its own. */
  sharesGrid(labelmapId: string) {
    const [store] = this.at(0, labelmapId);
    return !!store && (this.singleImage || !store.single);
  }

  /**
   * Leads from a voxel index of other storage to this frame. A brush on a
   * stack draws on one image, while a prediction can cover the volume over the
   * same images. Either one can be the frame. Undefined when they have no voxel
   * in common.
   */
  shiftOf(other: {
    labelmapId?: string;
    pixels: Pixels;
    volume?: Types.IImageVolume;
    imageId?: string;
    group?: number;
  }): number | undefined {
    const { imageId, pixels, volume, labelmapId } = other;
    if (other.group !== this.group) return;
    try {
      if (this.singleImage && !imageId) {
        const ids =
          getLabelmapGroupImages(volume, this.group) ?? volume?.imageIds ?? [];
        for (const store of this.at(0, labelmapId)) {
          const slice = ids.indexOf(store.imageId);
          if (slice >= 0) return -slice * this.size;
        }
        return;
      }
      for (let slice = 0; slice < (imageId ? this.depth : 1); slice++) {
        for (const store of this.at(slice, labelmapId))
          if (imageId ? store.imageId === imageId : store.pixels === pixels)
            return slice * this.size;
      }
    } catch (error) {
      if (!(error instanceof GridMismatch)) throw error;
    }
  }

  /** A binary image of the voxels that hold a segment other than this one. */
  occupied({ labelmapId, labelValue }: SegmentLabelmapBindingState) {
    const mask = new Uint8Array(this.length);
    for (const id of getLabelmapIds(this.mask)) {
      const own = id === labelmapId ? labelValue : 0;
      for (let slice = 0; slice < this.depth; slice++) {
        for (const store of this.at(slice, id)) {
          const values = storedSlice(store, this.size);
          const base = slice * this.size;
          for (let i = 0; i < this.size; i++)
            if (values[i] && values[i] !== own) mask[base + i] = 1;
        }
      }
    }
    return mask;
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
      const sources = mergedSources(id);
      if (sources)
        return sources.map((source) => this.imageStore(labelmapId, source));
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
    if (labelmapId === this.labelmapId) {
      if (!imageId) return this.volumeStores(labelmapId, this.pixels, volume);
      const store = this.imageStore(labelmapId, imageId, volume);
      return () => [store];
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
    const images = layer.imageIds?.length
      ? layer
      : volumeImages(cachedVolume(layer), labelmapId);
    if (!images) throw new GridMismatch();
    const known = new Map<number, SliceStore[]>();
    return (slice: number) => {
      let stores = known.get(slice);
      if (!stores) {
        const ids = imageId
          ? matchingFrames(images, {
              imageId,
              viewport,
              sourceLayer: getLabelmap(mask, this.labelmapId),
            })
          : getLabelmapImageIdsForReferencedImageId(
              images,
              this.referenceAt(slice)
            );
        const drawn = cachedVolume(layer);
        stores = ids.map((id) =>
          this.imageStore(
            labelmapId,
            id,
            // A volume shows one image for a slice that has several.
            showsImage(drawn, id, this.group) ? drawn : undefined
          )
        );
        known.set(slice, stores);
      }
      return stores;
    };
  }

  /** The source image under a slice of a volume. */
  private referenceAt(slice: number) {
    const id = this.imageAt(slice);
    const layer = getLabelmap(this.mask, this.labelmapId);
    const index = layer?.imageIds?.indexOf(id) ?? -1;
    const reference =
      index >= 0
        ? getReferencedImageIdForImageIndex(layer, index)
        : cache.getImage(id)?.referencedImageId;
    if (!reference) throw new GridMismatch();
    return reference;
  }
}

export type SliceValues = Types.PixelDataTypedArray | Int32Array;

/** Read access to one stored slice. Never write through the result. */
export function storedSlice(
  { pixels, offset }: SliceStore,
  size: number
): SliceValues {
  const all = pixels.getWritableScalarData?.();
  if (all && all.length >= offset + size)
    return all.subarray(offset, offset + size) as SliceValues;
  const slice = pixels._getWritableSlice?.(offset / size);
  if (slice?.length === size) return slice as SliceValues;
  const values = new Int32Array(size);
  for (let i = 0; i < size; i++) values[i] = pixels.getAtIndex(offset + i) ?? 0;
  return values;
}

function getLabelmapGroupImages(volume: Types.IImageVolume, group?: number) {
  return group
    ? (
        volume as Types.IImageVolume & {
          getDimensionGroupImageIds?(group: number): string[];
        }
      )?.getDimensionGroupImageIds?.(group)
    : undefined;
}

function showsImage(
  volume: Types.IImageVolume | undefined,
  imageId: string,
  group?: number
) {
  return !!(
    getLabelmapGroupImages(volume, group) ?? volume?.imageIds
  )?.includes(imageId);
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
