import { cache, type Types } from '@cornerstonejs/core';
import { awaitedEntries, isHeld, type Entry } from '../stateManagement/records';
import {
  bindingForEdit,
  getLabelmap,
} from '../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  getLabelmapPixels,
} from '../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import {
  originalFrame,
  originalPlace,
} from '../stateManagement/segmentation/labelmapModel/movedStorage';
import { storedImageIds } from '../stateManagement/segmentation/labelmapModel/layerSlices';
import { mergedSources } from '../stateManagement/segmentation/labelmapModel/mergedLabelmap';
import type { LabelmapLayer } from '../types/LabelmapTypes';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { layerVolume } from '../utilities/segmentation/labelmapFrame';
import type { Placement } from './draftProjection';

type Pixels = Types.IVoxelManager<number>;

/** Where a segment stores the voxels of a draft at the moment. */
export type DraftHome = Placement & {
  labelmapId?: string;
  /** The stored value of the segment on this layer. */
  label: number;
  layer?: LabelmapLayer;
};

/** The voxel buffer behind each marked slice, from before any layer move. */
export type Origins = ReadonlyMap<number, object | undefined>;

const maskOf = (entry: Entry) => entry.parent.data() as Segmentation;

function volumeOf(layer?: LabelmapLayer): Types.IImageVolume | undefined {
  const id = layer?.volumeId ?? layer?.geometryVolumeId;
  return id && cache.getVolume(id);
}

/** The identity of one slice: the voxel buffer behind it, from before any
 * layer move. The images decide whether voxels are the same. A volume over
 * them is only a view, unless it stores the voxels itself. */
export function frameOf(
  { pixels, volume, imageId }: Placement,
  slice: number,
  group?: number
): object | undefined {
  if (imageId) return originalFrame(cache.getImage(imageId)?.voxelManager);
  if (!volume || pixels.getWritableScalarData?.()) return originalFrame(pixels);
  const id = imageAt(volume, slice, group);
  return originalFrame((id && cache.getImage(id)?.voxelManager) || pixels);
}

function imageAt(volume: Types.IImageVolume, slice: number, group?: number) {
  const ids =
    getDynamicLabelmapDimensionGroup(volume, group)?.imageIds ??
    volume.imageIds;
  return ids?.[slice];
}

export function originsOf(
  home: DraftHome,
  slices: Iterable<number>,
  group?: number
): Origins {
  return new Map(
    Array.from(slices, (slice) => [slice, frameOf(home, slice, group)])
  );
}

/** The marked images are the same, and the layer still has them. An image that
 * an application took out of the mask can stay in the cache. */
function holds(
  home: DraftHome,
  origins: Origins,
  group: number | undefined,
  layer = home.layer
) {
  const images = layer && storedImageIds(layer);
  for (const [slice, origin] of origins) {
    if (frameOf(home, slice, group) !== origin) return false;
    const id =
      home.imageId ??
      (home.volume && !home.pixels.getWritableScalarData?.()
        ? imageAt(home.volume, slice, group)
        : undefined);
    if (
      id &&
      images?.size &&
      !(mergedSources(id) ?? [id]).every((source) => images.has(source))
    )
      return false;
  }
  return true;
}

const serials = new WeakMap<Entry, number>();
let lastSerial = 0;
function serialOf(entry: Entry) {
  const known = serials.get(entry);
  if (!known) serials.set(entry, ++lastSerial);
  return known ?? lastSerial;
}

/** Where every segment is stored, and whether it is locked. A preview shows
 * what it takes from the others, so it depends on both. One number can stand for
 * several segments, one after another, and each has its own rules. */
export function layoutOf(owner: Entry): string {
  const mask = owner.data() as Segmentation;
  return [...owner.children, ...awaitedEntries(owner)]
    .flatMap((entry) => {
      const { segmentIndex } = entry.target;
      const place = segmentIndex && bindingForEdit(mask, segmentIndex);
      const lock = isHeld(entry) ? '!' : '';
      return place
        ? `${serialOf(entry)}${lock}:${place.labelValue}@${place.labelmapId}`
        : [];
    })
    .join();
}

/**
 * Find the voxels of a draft in the current storage. The library can move the
 * segment to another layer, or make a new volume over the same images.
 * Returns undefined when an application replaced the binding or one of the
 * images, because the draft was not made for those voxels.
 */
export function findHome(
  entry: Entry,
  home: DraftHome,
  origins: Origins,
  group?: number,
  viewport?: Types.IViewport
): DraftHome | undefined {
  const mask = maskOf(entry);
  if (!home.labelmapId) return holds(home, origins, group) ? home : undefined;
  const binding = bindingForEdit(mask, entry.target.segmentIndex);
  const layer = binding && getLabelmap(mask, binding.labelmapId);
  if (!layer) return;
  const { labelmapId, labelValue: label } = binding;
  const stays = home.labelmapId === labelmapId && home.label === label;
  if (!stays) {
    const now = originalPlace(layer, label);
    const then = home.layer && originalPlace(home.layer, home.label);
    if (
      now.label !== then?.label ||
      now.layer.labelmapId !== then.layer.labelmapId
    )
      return;
  }
  // Every pane draws the volume that the layer names now.
  const { volume } = home;
  const drawn = volumeOf(layer);
  const kept =
    !drawn && volume && cache.getVolume(volume.volumeId) === volume
      ? volume
      : drawn;
  if (home.imageId) {
    if (stays && holds(home, origins, group, layer))
      return kept === volume && layer === home.layer
        ? home
        : { ...home, layer, volume: kept };
    if (stays) return;
    const origin = origins.get(0);
    const imageId = (layer.imageIds ?? drawn?.imageIds)?.find(
      (id) => originalFrame(cache.getImage(id)?.voxelManager) === origin
    );
    if (!imageId) return;
    const pixels = cache.getImage(imageId).voxelManager as Pixels;
    return { labelmapId, label, layer, pixels, volume: drawn, imageId };
  }
  if (stays && kept === volume && holds(home, origins, group, layer))
    return layer === home.layer ? home : { ...home, layer };
  if (!volume) return;
  const next = layerVolume(mask, layer, viewport);
  const pixels = getLabelmapPixels(next, group);
  if (
    !pixels ||
    pixels.dimensions.some(
      (size, axis) => size !== home.pixels.dimensions[axis]
    )
  )
    return;
  const moved = { labelmapId, label, layer, pixels, volume: next };
  return holds(moved, origins, group) ? moved : undefined;
}
