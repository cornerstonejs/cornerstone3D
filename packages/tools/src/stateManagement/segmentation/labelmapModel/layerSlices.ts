import { cache, utilities, type Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  getDynamicLabelmapGroups,
  getDynamicLabelmapImageIds,
  isDynamicLabelmapVolume,
} from './dynamicLabelmapVolume';
import { labelmapFrameGroup } from './labelmapFrames';
import { forEachLabelmapImageReference } from './labelmapImageIdMapping';
import { cachedLabelmapVolume } from './labelmapLayerStore';

type Pixels = Types.IVoxelManager<number>;

/** An edit needs voxels that some segment under it does not have, or a layer
 * that cannot be made. It is refused as a whole then. */
export class GridMismatch extends Error {
  constructor(
    message = 'The segments under this edit are stored on different voxel grids',
    options?: { cause: unknown }
  ) {
    super(message, options);
  }
}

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

/** Everything that stores labels for one source image. An application can keep
 * several mask images for it. */
export type LayerSlice = { stores: SliceStore[]; group?: number };

/** The volume that stores a layer. One that the library made over the images of
 * the layer is only a view. */
function volumeOf(layer: LabelmapLayer) {
  if (layer.volumeId) return cachedLabelmapVolume(layer);
}

/** The mask images that store the voxels of a layer now, in every phase. */
export function storedImages(layer: LabelmapLayer): readonly string[] {
  const volume = volumeOf(layer);
  return (
    (volume && (getDynamicLabelmapImageIds(volume) ?? volume.imageIds)) ||
    (layer.imageIds ?? [])
  );
}

export function storedImageIds(layer: LabelmapLayer): Set<string> {
  return new Set(storedImages(layer));
}

/**
 * Every slice of a layer, in every phase, by source image. The position in a
 * list says nothing: a volume sorts its images, and a layer keeps the order of
 * the application. Undefined when a part is not in the cache, because nobody
 * can tell what it holds.
 */
export function slicesOf(
  layer: LabelmapLayer
): Map<string, LayerSlice> | undefined {
  const { labelmapId } = layer;
  const volume = volumeOf(layer);
  const result = new Map<string, LayerSlice>();
  let complete = true;

  function add(source: string, store: SliceStore, group?: number) {
    const slice = result.get(source);
    if (slice) slice.stores.push(store);
    else result.set(source, { stores: [store], group });
  }
  function addImage(source: string, imageId: string, group?: number) {
    const pixels = cache.getImage(imageId)?.voxelManager as Pixels;
    if (!pixels) {
      complete = false;
      return;
    }
    const current = () => cache.getImage(imageId)?.voxelManager === pixels;
    add(
      source,
      { labelmapId, pixels, offset: 0, imageId, single: true, current },
      group
    );
  }

  if (isDynamicLabelmapVolume(volume)) {
    // The images of the volume follow the phase that it shows.
    for (const group of getDynamicLabelmapGroups(volume))
      group.imageIds.forEach((id, i) =>
        addImage(group.referencedImageIds[i], id, group.dimensionGroupNumber)
      );
    return complete ? result : undefined;
  }
  if (!volume) {
    if (layer.volumeId && !layer.imageIds?.length) return;
    forEachLabelmapImageReference(layer, (source, id) =>
      addImage(source, id, labelmapFrameGroup(layer, source))
    );
    return complete ? result : undefined;
  }

  const { imageIds = [], voxelManager, referencedImageIds } = volume;
  const named = new Map<string, string>();
  if (layer.referencedImageIds?.length)
    forEachLabelmapImageReference(layer, (source, id) => named.set(id, source));
  const whole = layer.referencedVolumeId ?? volume.referencedVolumeId;
  const sourceOf = (k: number) =>
    named.get(imageIds[k]) ??
    (imageIds[k] && cache.getImage(imageIds[k])?.referencedImageId) ??
    (referencedImageIds ?? layer.referencedImageIds)?.[k] ??
    (whole ? `${whole}#${k}` : imageIds[k]);
  const pixels = voxelManager as Pixels;
  // A volume with an array of its own stores the voxels itself.
  if (
    pixels.getWritableScalarData?.() ||
    !imageIds.length ||
    !imageIds.every((id) => cache.getImage(id)?.voxelManager)
  ) {
    const [width, height, depth] = pixels.dimensions;
    const current = () => cache.getVolume(volume.volumeId) === volume;
    for (let k = 0; k < depth; k++)
      add(sourceOf(k) ?? `${volume.volumeId}#${k}`, {
        labelmapId,
        pixels,
        offset: k * width * height,
        volume,
        current,
      });
    return result;
  }
  imageIds.forEach((id, k) =>
    addImage(sourceOf(k), id, labelmapFrameGroup(layer, sourceOf(k)))
  );
  return result;
}

export type SliceValues = Types.PixelDataTypedArray | Int32Array;

/** Read access to one stored slice. Never write through the result. */
export function storedSlice(
  { pixels, offset }: Pick<SliceStore, 'pixels' | 'offset'>,
  size: number
): SliceValues {
  const runs = utilities.VoxelManager.expandRLESlice(pixels, offset / size);
  if (runs?.length === size) return runs;
  const all = pixels.getWritableScalarData?.();
  if (all && all.length >= offset + size)
    return all.subarray(offset, offset + size) as SliceValues;
  const slice = pixels._getWritableSlice?.(offset / size);
  if (slice?.length === size) return slice as SliceValues;
  const values = new Int32Array(size);
  for (let i = 0; i < size; i++) values[i] = pixels.getAtIndex(offset + i) ?? 0;
  return values;
}
