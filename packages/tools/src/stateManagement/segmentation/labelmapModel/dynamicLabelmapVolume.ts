import { cache, ImageVolume, metaData, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  framesByVolume,
  positionOf,
  splitByVolume,
  splitLabelmapFrames,
  type LabelmapSplit,
} from './labelmapFrames';

const {
  VoxelManager,
  deepClone,
  generateVolumePropsFromImageIds,
  sortImageIdsAndGetSpacing,
} = utilities;

type Groups = {
  /** The mask image of each slice, with a hole where a phase has none. A phase
   * without any images is a hole itself. */
  imageIdGroups: string[][];
  /** The source images in the same places. */
  referencedImageIdGroups: string[][];
  groupIndexByReferencedImageId: Map<string, number>;
  /** One image for each slice of the grid, of any phase. */
  gridImageIds: string[];
};

/** The images of a phase without its holes. The result is always the same
 * object, because a view of the phase is kept for it. */
const listed = new WeakMap<string[], string[]>();
function listOf(slices: string[] | undefined): string[] {
  if (!slices) return NO_IMAGES;
  let list = listed.get(slices);
  if (!list) {
    list = slices.filter(Boolean);
    if (list.length === slices.length) list = slices;
    listed.set(slices, list);
  }
  return list;
}
const NO_IMAGES: string[] = [];

/**
 * An image-backed volume with storage for every phase. Core uses the same
 * per-pane texture and sample paths for this overlay and its source images.
 * Only the shared playback cursor changes imageIds on the cached volume.
 */
class DynamicLabelmap extends ImageVolume {
  private groupIndex: number;
  constructor(
    props: ConstructorParameters<typeof ImageVolume>[0],
    public groups: Groups
  ) {
    super(props);
    this.groupIndex = groups.imageIdGroups.findIndex(Boolean);
    this.numDimensionGroups = groups.imageIdGroups.length;
  }

  get dimensionGroupNumber() {
    return this.groupIndex + 1;
  }

  set dimensionGroupNumber(group: number) {
    const imageIds = this.getDimensionGroupImageIds(group);
    if (!imageIds.length || this.dimensionGroupNumber === group) return;
    this.groupIndex = group - 1;
    (
      this.voxelManager as unknown as {
        setDimensionGroupNumber(n: number): void;
      }
    ).setDimensionGroupNumber(group);
    this.imageIds = imageIds;
    this.referencedImageIds = listOf(
      this.groups.referencedImageIdGroups[this.groupIndex]
    );
    this.invalidate();
  }

  /** Takes images of more phases, or their final numbers. The volume and its
   * actors stay as they are, and it shows the same phase. */
  setGroups(groups: Groups) {
    this.groupIndex =
      groups.groupIndexByReferencedImageId.get(this.referencedImageIds[0]) ??
      this.groupIndex;
    this.groups = groups;
    this.numDimensionGroups = groups.imageIdGroups.length;
    this.voxelManager = createGroupVoxelManager(
      groups,
      this.dimensionGroupNumber,
      this.dimensions,
      this.volumeId
    );
    this.imageData.set({ voxelManager: this.voxelManager }, true);
    this.imageIds = listOf(groups.imageIdGroups[this.groupIndex]);
    this.referencedImageIds = listOf(
      groups.referencedImageIdGroups[this.groupIndex]
    );
    framesByVolume.set(this, groups.referencedImageIdGroups.map(listOf));
    this.invalidate();
  }

  scroll(delta: number) {
    const groups = this.groups.imageIdGroups.flatMap((_, i) => i + 1);
    const count = groups.length;
    const index = groups.indexOf(this.dimensionGroupNumber);
    this.dimensionGroupNumber =
      groups[(((index + delta) % count) + count) % count];
  }

  getCurrentDimensionGroupImageIds() {
    return this.imageIds;
  }
  getDimensionGroupImageIds(group: number) {
    return listOf(this.groups.imageIdGroups[group - 1]);
  }
  /** Undefined for a slice that the phase does not have, as in the volume of
   * the series. */
  getDimensionGroupSliceImageIds(group: number): (string | undefined)[] {
    return this.groups.imageIdGroups[group - 1] ?? NO_IMAGES;
  }
}

/** Phases that are known to be no regular grid. */
const uneven = new WeakSet<LabelmapSplit>();
const dimensionGroupByVoxelManager = new WeakMap<object, number>();
const volumeIdBySegmentationId = new Map<string, string>();

/**
 * Creates one labelmap volume for a labelmap whose referenced images are the
 * dimension groups of a 4D series, for example a dynamic PET or a cardiac cine.
 *
 * The volume has one slice for each position, like one dimension group of the
 * image volume. Internally it holds the labelmap images of every dimension group,
 * and its voxel manager, `imageIds` and `referencedImageIds` give the images
 * of one dimension group. `syncDynamicLabelmapVolume` selects the dimension group that
 * a dynamic image volume shows. The labelmap images keep their own storage,
 * so an RLE labelmap stays RLE.
 *
 * The group on each viewport selects its image IDs and voxel manager.
 *
 * @returns the cached volume, or undefined when the referenced images are not
 *     a 4D series, or when a referenced image has no labelmap image
 */
function createDynamicLabelmapVolume(
  volumeId: string,
  layer: LabelmapLayer
): Types.IImageVolume | undefined {
  const split = splitLabelmapFrames(layer);
  if (!split || uneven.has(split)) return;
  const groups = groupsOf(split);
  if (!groups) {
    if ([...split.imageIdByReferencedImageId.values()].every(positionOf))
      uneven.add(split);
    return;
  }
  const volume = createGroupedVolume(volumeId, groups);
  splitByVolume.set(volume, split);
  return volume;
}

const groupsOf = (split: LabelmapSplit) =>
  sortedGroups(
    split.unsortedReferencedGroups,
    split.imageIdByReferencedImageId
  );

/**
 * Gives a volume from `createDynamicLabelmapVolume` the phase numbers of its
 * series. A mask can be asked for before its series is known, and a mask of
 * phases 10 and 20 then counts them as 1 and 2.
 */
function renumberDynamicLabelmapVolume(
  volume: Types.IImageVolume,
  layer: LabelmapLayer
): void {
  if (!splitByVolume.has(volume)) return;
  const split = splitLabelmapFrames(layer);
  if (!split || splitByVolume.get(volume) === split) return;
  splitByVolume.set(volume, split);
  const groups = groupsOf(split);
  if (!groups) return;
  (volume as DynamicLabelmap).setGroups(groups);
  followImageVolume(volume);
}

type Plane = { place: vec3; normal: vec3 };

function planeOf(imageId: string): Plane | undefined {
  const plane = metaData.get('imagePlaneModule', imageId);
  const axes = plane?.imageOrientationPatient;
  if (!plane?.imagePositionPatient || !axes) return;
  return {
    place: plane.imagePositionPatient,
    normal: vec3.cross(vec3.create(), axes.slice(0, 3), axes.slice(3, 6)),
  };
}

/** Two images lie on the same slice within this distance, in mm. */
const SLICE_TOLERANCE = 1e-2;

/**
 * The slice of every image when the phases do not have the same ones. The grid
 * has each slice that some phase has, and a phase keeps a hole for the others.
 * Undefined when these slices are not a regular grid, or when a phase has two
 * images on one.
 */
function placeOnSlices(groups: string[][]) {
  const slices: { imageId: string; place: vec3 }[] = [];
  const sliceOf = new Map<string, number>();
  for (const imageId of groups.flat()) {
    const plane = planeOf(imageId);
    if (!plane) return;
    let slice = slices.findIndex(
      ({ place }) => vec3.distance(place, plane.place) < SLICE_TOLERANCE
    );
    if (slice < 0) slice = slices.push({ imageId, place: plane.place }) - 1;
    sliceOf.set(imageId, slice);
  }
  const ids = slices.map(({ imageId }) => imageId);
  if (!utilities.isRegularVolumeGrid(ids)) return;
  const gridImageIds = sortImageIdsAndGetSpacing([...ids]).sortedImageIds;
  const order = ids.map((id) => gridImageIds.indexOf(id));
  const imageIdGroups = groups.map((group) => {
    const places: string[] = new Array(ids.length);
    for (const imageId of group) places[order[sliceOf.get(imageId)]] = imageId;
    return places;
  });
  const complete = groups.every(
    (group, g) => listOf(imageIdGroups[g]).length === group.length
  );
  return complete ? { imageIdGroups, gridImageIds } : undefined;
}

/** Whether slice k lies at the same place in every phase. */
function sharesSlices(groups: string[][]) {
  const [first] = groups.filter(Boolean);
  const planes = first.map(planeOf);
  return groups.every(
    (group) =>
      group.length === first.length &&
      group.every((id, k) => {
        const plane = group === first ? planes[k] : planeOf(id);
        return (
          !plane ||
          !planes[k] ||
          Math.abs(
            vec3.dot(planes[k].normal, plane.place) -
              vec3.dot(planes[k].normal, planes[k].place)
          ) < SLICE_TOLERANCE
        );
      })
  );
}

/** Sorts the mask images of each phase by position. Undefined when the images
 * of a phase are not a regular grid. A phase without images stays a hole. */
function sortedGroups(
  unsortedReferencedGroups: string[][],
  imageIdByReferencedImageId: Map<string, string>
): Groups | undefined {
  const referencedImageIdByImageId = new Map<string, string>();
  imageIdByReferencedImageId.forEach((imageId, referencedImageId) =>
    referencedImageIdByImageId.set(imageId, referencedImageId)
  );

  // Validate each phase independently. Checking the flattened image list
  // would mistake repeated slice positions in different phases for gaps.
  const groups = unsortedReferencedGroups.map((references) =>
    references.map((id) => imageIdByReferencedImageId.get(id))
  );
  const sorted = groups.every(utilities.isRegularVolumeGrid)
    ? groups.map((ids) => sortImageIdsAndGetSpacing([...ids]).sortedImageIds)
    : undefined;
  const { imageIdGroups, gridImageIds } =
    sorted && sharesSlices(sorted)
      ? { imageIdGroups: sorted, gridImageIds: sorted.find(Boolean) }
      : (placeOnSlices(groups) ?? {});
  if (!imageIdGroups) return;
  const referencedImageIdGroups = imageIdGroups.map((imageIds) =>
    imageIds.map((imageId) => referencedImageIdByImageId.get(imageId))
  );

  const groupIndexByReferencedImageId = new Map<string, number>();
  referencedImageIdGroups.forEach((referencedImageIds, groupIndex) =>
    referencedImageIds.forEach((referencedImageId) =>
      groupIndexByReferencedImageId.set(referencedImageId, groupIndex)
    )
  );

  return {
    imageIdGroups,
    referencedImageIdGroups,
    groupIndexByReferencedImageId,
    gridImageIds,
  };
}

const createGroupVoxelManager = (
  { imageIdGroups }: Groups,
  dimensionGroupNumber: number,
  dimensions: Types.Point3,
  id: string
) =>
  VoxelManager.createScalarDynamicVolumeVoxelManager({
    imageIdGroups,
    dimensionGroupNumber,
    dimensions,
    numberOfComponents: 1,
    id,
  });

function createGroupedVolume(
  volumeId: string,
  groups: Groups
): Types.IImageVolume {
  const { imageIdGroups, referencedImageIdGroups, gridImageIds } = groups;
  const first = imageIdGroups.findIndex(Boolean);
  const volumeProps = generateVolumePropsFromImageIds(
    [...gridImageIds],
    volumeId
  );
  const voxelManager = createGroupVoxelManager(
    groups,
    first + 1,
    volumeProps.dimensions,
    volumeId
  );

  const volume = new DynamicLabelmap(
    {
      volumeId,
      dataType: volumeProps.dataType,
      metadata: deepClone(volumeProps.metadata),
      dimensions: volumeProps.dimensions,
      spacing: volumeProps.spacing,
      origin: volumeProps.origin,
      direction: volumeProps.direction,
      imageIds: listOf(imageIdGroups[first]),
      referencedImageIds: listOf(referencedImageIdGroups[first]),
      voxelManager,
    },
    groups
  );
  framesByVolume.set(volume, referencedImageIdGroups.map(listOf));
  cache.putVolumeSync(volumeId, volume);

  followImageVolume(volume);

  return volume;
}

/** Moves to the dimension group that a cached image volume already shows. */
function followImageVolume(volume: Types.IImageVolume): void {
  for (const imageVolume of cache.getVolumes()) {
    if (syncDynamicLabelmapVolume(volume, imageVolume)) {
      break;
    }
  }
}

/**
 * The volume of a mask that is made phase by phase, as a pane shows them. It
 * has the phases that the layer holds, also when that is one so far, and shows
 * nothing in the others. A later call gives the same volume the phases that the
 * layer got since.
 *
 * @param references - The source images of each phase, with a hole for a phase
 * that has no images.
 * @returns undefined when the images of a phase are not a regular grid. The
 * images then show on a stack only.
 */
function createOrExtendPhasedVolume(
  volumeId: string,
  references: string[][],
  imageIdByReferencedImageId: Map<string, string>
): Types.IImageVolume | undefined {
  const groups = sortedGroups(references, imageIdByReferencedImageId);
  if (!groups) return;
  const volume = cache.getVolume(volumeId);
  if (!(volume instanceof DynamicLabelmap))
    return createGroupedVolume(volumeId, groups);
  volume.setGroups(groups);
  // The playback can have moved on to the phase that joined.
  followImageVolume(volume);
  return volume;
}

/**
 * Selects the dimension group of a dynamic labelmap volume that a dynamic image
 * volume shows.
 *
 * @returns true when the labelmap volume changed its dimension group
 */
function syncDynamicLabelmapVolume(
  labelmapVolume: Types.IImageVolume,
  imageVolume: Types.IImageVolume
): boolean {
  const currentImageIds = (
    imageVolume as Partial<Types.IDynamicImageVolume> & {
      getCurrentDimensionGroupImageIds?: () => string[];
    }
  ).getCurrentDimensionGroupImageIds?.();
  // The mask can miss the first slices of the phase.
  const covered =
    labelmapVolume instanceof DynamicLabelmap
      ? currentImageIds?.find((id) =>
          labelmapVolume.groups.groupIndexByReferencedImageId.has(id)
        )
      : undefined;

  return (
    !!covered && syncDynamicLabelmapVolumeToImageId(labelmapVolume, covered)
  );
}

/**
 * Selects the dimension group of a dynamic labelmap volume that holds a referenced
 * image, for example the image on display in a stack viewport.
 *
 * @returns true when the labelmap volume changed its dimension group
 */
function syncDynamicLabelmapVolumeToImageId(
  labelmapVolume: Types.IImageVolume,
  referencedImageId: string
): boolean {
  if (!(labelmapVolume instanceof DynamicLabelmap)) return false;
  const groupIndex =
    labelmapVolume.groups.groupIndexByReferencedImageId.get(referencedImageId);
  if (
    groupIndex === undefined ||
    groupIndex + 1 === labelmapVolume.dimensionGroupNumber
  )
    return false;
  labelmapVolume.dimensionGroupNumber = groupIndex + 1;
  return true;
}

/**
 * True when the labelmap has a dimension group for the referenced image, or when
 * the volume is not a dynamic labelmap volume. An edit must stop when this is
 * false, because the labelmap still shows its last covered dimension group.
 */
function isDynamicLabelmapImageCovered(
  labelmapVolume: Types.IImageVolume | undefined,
  referencedImageId: string | undefined
): boolean {
  return (
    !(labelmapVolume instanceof DynamicLabelmap) ||
    labelmapVolume.groups.groupIndexByReferencedImageId.has(referencedImageId)
  );
}

/** The 4D image volume that a labelmap belongs to. Of several volumes over the
 * same images, the one that the pane shows. */
function sourceVolumeOf(volume: DynamicLabelmap, pane?: Types.IViewport) {
  const [reference] = volume.groups.groupIndexByReferencedImageId.keys();
  const uri = utilities.imageIdToURI(reference);
  const shown = (
    pane as Types.IViewport & { getVolumeIds?(): string[] }
  )?.getVolumeIds?.();
  const sources = cache
    .getVolumes()
    .filter(
      (source) =>
        source !== volume &&
        source?.isDynamicVolume?.() &&
        source.getImageURIIndex?.(uri) != null
    ) as Types.IDynamicImageVolume[];
  return (
    sources.find(({ volumeId }) => shown?.includes(volumeId)) ?? sources[0]
  );
}

/**
 * The dimension group of the labelmap that belongs to what a pane shows, or to
 * the shared playback cursor without a pane. Undefined when the labelmap has no
 * images there. Its own cursor stays on the last group that it covers, so it
 * says nothing about the images on display.
 */
function shownDimensionGroup(volume: DynamicLabelmap, pane?: Types.IViewport) {
  const groups = volume.groups.groupIndexByReferencedImageId;
  const numberOf = (imageId: string) =>
    groups.has(imageId) ? groups.get(imageId) + 1 : undefined;
  const shown = numberOf(
    (
      pane as Types.IViewport & { getCurrentImageId?(): string }
    )?.getCurrentImageId?.()
  );
  if (shown) return shown;
  const source = sourceVolumeOf(volume, pane);
  if (!source) return utilities.getViewportDimensionGroup(pane, volume);
  return source
    .getDimensionGroupImageIds(
      utilities.getViewportDimensionGroup(pane, source)
    )
    ?.map(numberOf)
    .find(Boolean);
}

/**
 * Gets the dimension group that a dynamic labelmap volume shows, and a voxel
 * manager that stays on that dimension group.
 *
 * An edit and its undo memo use this voxel manager, so that an undo after a
 * change of dimension group restores the dimension group of the edit.
 *
 * @returns undefined for a volume that is not a dynamic labelmap volume, and
 *     for a dimension group that the labelmap does not cover. The lists of images
 *     have one place for each slice, with a hole where the group has no image.
 */
function getDynamicLabelmapDimensionGroup(
  volume?: Types.IImageVolume,
  pane?: Types.IViewport | number
) {
  if (!(volume instanceof DynamicLabelmap)) return;

  const dimensionGroupNumber =
    typeof pane === 'number' ? pane : shownDimensionGroup(volume, pane);
  if (!dimensionGroupNumber) return;
  const imageIds = volume.groups.imageIdGroups[dimensionGroupNumber - 1];
  if (!imageIds) return;
  const voxelManager = (
    volume.voxelManager as unknown as {
      getDimensionGroupVoxelManager(n: number): Types.IVoxelManager<number>;
    }
  ).getDimensionGroupVoxelManager(dimensionGroupNumber);
  dimensionGroupByVoxelManager.set(voxelManager, dimensionGroupNumber);
  return {
    dimensionGroupNumber,
    voxelManager,
    imageIds,
    referencedImageIds:
      volume.groups.referencedImageIdGroups[dimensionGroupNumber - 1],
  };
}

/** A 3D mask is shared. A missing 4D group must never fall back to
 * the manager for a different group, even during an unmount. */
function getLabelmapPixels(
  volume?: Types.IImageVolume,
  pane?: Types.IViewport | number
) {
  return volume instanceof DynamicLabelmap
    ? getDynamicLabelmapDimensionGroup(volume, pane)?.voxelManager
    : (volume?.voxelManager as Types.IVoxelManager<number>);
}

/** Enumerate only stored groups, keeping the original series numbers. */
function getDynamicLabelmapGroups(volume: Types.IImageVolume) {
  return volume instanceof DynamicLabelmap
    ? volume.groups.imageIdGroups.flatMap((_, i) =>
        getDynamicLabelmapDimensionGroup(volume, i + 1)
      )
    : [];
}

/** The dimension group of a voxel manager from `getDynamicLabelmapDimensionGroup`. */
function getVoxelManagerDimensionGroup(
  voxelManager: unknown
): number | undefined {
  return dimensionGroupByVoxelManager.get(voxelManager as object);
}

/** Records the dynamic labelmap volume of a segmentation. */
function setDynamicLabelmapVolumeId(
  segmentationId: string,
  volumeId: string
): void {
  volumeIdBySegmentationId.set(segmentationId, volumeId);
}

/**
 * The dimension group that the dynamic labelmap volume of a segmentation shows.
 * Creates no volume.
 */
function getDynamicLabelmapDimensionGroupForSegmentation(
  segmentationId: string
): number | undefined {
  const volumeId = volumeIdBySegmentationId.get(segmentationId);
  const volume = volumeId && cache.getVolume(volumeId);
  return volume instanceof DynamicLabelmap
    ? volume.dimensionGroupNumber
    : undefined;
}

/** The labelmap images of every dimension group of a dynamic labelmap volume. */
function getDynamicLabelmapImageIds(
  volume?: Types.IImageVolume
): string[] | undefined {
  return volume instanceof DynamicLabelmap
    ? volume.groups.imageIdGroups.flat()
    : undefined;
}

/** True for a labelmap volume that `createDynamicLabelmapVolume` made. */
function isDynamicLabelmapVolume(volume?: Types.IImageVolume): boolean {
  return volume instanceof DynamicLabelmap;
}

export {
  createDynamicLabelmapVolume,
  createOrExtendPhasedVolume,
  getDynamicLabelmapImageIds,
  getDynamicLabelmapDimensionGroup,
  getDynamicLabelmapGroups,
  getLabelmapPixels,
  getDynamicLabelmapDimensionGroupForSegmentation,
  getVoxelManagerDimensionGroup,
  isDynamicLabelmapImageCovered,
  isDynamicLabelmapVolume,
  renumberDynamicLabelmapVolume,
  setDynamicLabelmapVolumeId,
  syncDynamicLabelmapVolume,
  syncDynamicLabelmapVolumeToImageId,
};
