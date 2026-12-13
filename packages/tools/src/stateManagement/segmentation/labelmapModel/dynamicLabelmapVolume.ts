import { cache, ImageVolume, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { framesByVolume, splitLabelmapFrames } from './labelmapFrames';

const {
  VoxelManager,
  deepClone,
  generateVolumePropsFromImageIds,
  sortImageIdsAndGetSpacing,
} = utilities;

type Groups = {
  imageIdGroups: string[][];
  referencedImageIdGroups: string[][];
  groupIndexByReferencedImageId: Map<string, number>;
};

/**
 * An image-backed volume with storage for every phase. Core uses the same
 * per-pane texture and sample paths for this overlay and its source images.
 * Only the shared playback cursor changes imageIds on the cached volume.
 */
class DynamicLabelmap extends ImageVolume {
  private groupIndex: number;
  constructor(
    props: ConstructorParameters<typeof ImageVolume>[0],
    readonly groups: Groups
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
    this.referencedImageIds =
      this.groups.referencedImageIdGroups[this.groupIndex];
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
    return this.groups.imageIdGroups[group - 1] ?? [];
  }
}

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
  if (!split) return;
  const { imageIdByReferencedImageId, unsortedReferencedGroups } = split;

  const referencedImageIdByImageId = new Map<string, string>();
  imageIdByReferencedImageId.forEach((imageId, referencedImageId) =>
    referencedImageIdByImageId.set(imageId, referencedImageId)
  );

  const first = unsortedReferencedGroups.findIndex(Boolean);
  const firstGroup = unsortedReferencedGroups[first].map((referencedImageId) =>
    imageIdByReferencedImageId.get(referencedImageId)
  );
  const volumeProps = generateVolumePropsFromImageIds(firstGroup, volumeId);
  const scanAxisNormal = volumeProps.direction.slice(6, 9) as Types.Point3;

  const imageIdGroups = unsortedReferencedGroups.map(
    (referencedImageIds) =>
      sortImageIdsAndGetSpacing(
        referencedImageIds.map((referencedImageId) =>
          imageIdByReferencedImageId.get(referencedImageId)
        ),
        scanAxisNormal
      ).sortedImageIds
  );
  const referencedImageIdGroups = imageIdGroups.map((imageIds) =>
    imageIds.map((imageId) => referencedImageIdByImageId.get(imageId))
  );

  const groupIndexByReferencedImageId = new Map<string, number>();
  referencedImageIdGroups.forEach((referencedImageIds, groupIndex) =>
    referencedImageIds.forEach((referencedImageId) =>
      groupIndexByReferencedImageId.set(referencedImageId, groupIndex)
    )
  );

  const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
    imageIdGroups,
    dimensionGroupNumber: first + 1,
    dimensions: volumeProps.dimensions,
    numberOfComponents: 1,
    id: volumeId,
  });

  const volume = new DynamicLabelmap(
    {
      volumeId,
      dataType: volumeProps.dataType,
      metadata: deepClone(volumeProps.metadata),
      dimensions: volumeProps.dimensions,
      spacing: volumeProps.spacing,
      origin: volumeProps.origin,
      direction: volumeProps.direction,
      imageIds: imageIdGroups[first],
      referencedImageIds: referencedImageIdGroups[first],
      voxelManager,
    },
    { imageIdGroups, referencedImageIdGroups, groupIndexByReferencedImageId }
  );
  framesByVolume.set(volume, referencedImageIdGroups);
  cache.putVolumeSync(volumeId, volume);

  // Start on the dimension group that a cached image volume already shows.
  for (const imageVolume of cache.getVolumes()) {
    if (syncDynamicLabelmapVolume(volume, imageVolume)) {
      break;
    }
  }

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

  return Boolean(
    currentImageIds?.length &&
      syncDynamicLabelmapVolumeToImageId(labelmapVolume, currentImageIds[0])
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

/**
 * Gets the dimension group that a dynamic labelmap volume shows, and a voxel
 * manager that stays on that dimension group.
 *
 * An edit and its undo memo use this voxel manager, so that an undo after a
 * change of dimension group restores the dimension group of the edit.
 *
 * @returns undefined for a volume that is not a dynamic labelmap volume
 */
function getDynamicLabelmapDimensionGroup(
  volume?: Types.IImageVolume,
  pane?: Types.IViewport | number
) {
  if (!(volume instanceof DynamicLabelmap)) return;

  const imageId =
    typeof pane === 'object' &&
    (
      pane as Types.IViewport & { getCurrentImageId?(): string }
    )?.getCurrentImageId?.();
  const index = imageId
    ? volume.groups.groupIndexByReferencedImageId.get(imageId)
    : undefined;
  const dimensionGroupNumber =
    typeof pane === 'number'
      ? pane
      : index !== undefined
        ? index + 1
        : utilities.getViewportDimensionGroup(pane, volume);
  const imageIds = volume.getDimensionGroupImageIds(dimensionGroupNumber);
  if (!imageIds.length) return;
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
  getDynamicLabelmapImageIds,
  getDynamicLabelmapDimensionGroup,
  getDynamicLabelmapGroups,
  getLabelmapPixels,
  getDynamicLabelmapDimensionGroupForSegmentation,
  getVoxelManagerDimensionGroup,
  isDynamicLabelmapImageCovered,
  isDynamicLabelmapVolume,
  setDynamicLabelmapVolumeId,
  syncDynamicLabelmapVolume,
  syncDynamicLabelmapVolumeToImageId,
};
