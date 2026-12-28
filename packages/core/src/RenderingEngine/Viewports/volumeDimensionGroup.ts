import type {
  IDynamicImageVolume,
  IImageVolume,
  EventTypes,
} from '../../types';
import { Events } from '../../enums';
import eventTarget from '../../eventTarget';
import VoxelManager from '../../utilities/VoxelManager';
import triggerEvent from '../../utilities/triggerEvent';

type DimensionGroupViewState = { dimensionGroupNumber?: number };

type DimensionGroupVoxelManagers = {
  getDimensionGroupVoxelManager?: (
    dimensionGroupNumber: number
  ) => IImageVolume['voxelManager'] | undefined;
};

/** The views of a dynamic volume at a dimension group, one for each group. */
const dimensionGroupVolumes = new WeakMap<
  IImageVolume,
  Map<number, IImageVolume>
>();

/**
 * The dimension group of its own that a viewport shows of a volume: the
 * `dimensionGroupNumber` of its view state, when the volume is dynamic and
 * has that group. Undefined when the viewport shows the dimension group of
 * the volume (`volume.dimensionGroupNumber`), and for a volume that is not
 * dynamic.
 */
export function getOwnDimensionGroupNumber(
  viewState: DimensionGroupViewState | undefined,
  volume: IImageVolume | undefined
): number | undefined {
  const dimensionGroupNumber = viewState?.dimensionGroupNumber;

  if (
    !Number.isInteger(dimensionGroupNumber) ||
    dimensionGroupNumber < 1 ||
    !volume?.isDynamicVolume?.() ||
    dimensionGroupNumber > (volume as IDynamicImageVolume).numDimensionGroups
  ) {
    return;
  }

  return dimensionGroupNumber;
}

/**
 * The dimension group that a viewport shows of a volume: its own
 * (`getOwnDimensionGroupNumber`), else the dimension group of the volume.
 * Undefined for a volume that is not dynamic.
 */
export function getShownDimensionGroupNumber(
  viewState: DimensionGroupViewState | undefined,
  volume: IImageVolume | undefined
): number | undefined {
  if (!volume?.isDynamicVolume?.()) {
    return;
  }

  return (
    getOwnDimensionGroupNumber(viewState, volume) ??
    (volume as IDynamicImageVolume).dimensionGroupNumber
  );
}

/**
 * The volume that a sampled slice path of a viewport reads: the volume
 * itself, or, when the viewport shows a dimension group of its own that is
 * not the dimension group of the volume, a view of the volume whose voxel
 * manager and `dimensionGroupNumber` are those of that group. The view reads
 * every other member from the volume, and one view is kept for each group.
 */
export function getDimensionGroupVolume(
  volume: IImageVolume,
  viewState: DimensionGroupViewState | undefined
): IImageVolume {
  const dimensionGroupNumber = getOwnDimensionGroupNumber(viewState, volume);

  if (!dimensionGroupNumber) {
    return volume;
  }

  const voxelManager = (
    volume.voxelManager as DimensionGroupVoxelManagers | undefined
  )?.getDimensionGroupVoxelManager?.(dimensionGroupNumber);

  const imageIds = (volume as IDynamicImageVolume).getDimensionGroupImageIds?.(
    dimensionGroupNumber
  );
  if (
    !voxelManager &&
    !imageIds?.length &&
    dimensionGroupNumber ===
      (volume as IDynamicImageVolume).dimensionGroupNumber
  ) {
    return volume;
  }

  let views = dimensionGroupVolumes.get(volume);

  if (!views) {
    views = new Map();
    dimensionGroupVolumes.set(volume, views);
  }

  const kept = views.get(dimensionGroupNumber);

  if (
    kept &&
    kept.voxelManager === (voxelManager ?? volume.voxelManager) &&
    kept.imageIds === (imageIds ?? volume.imageIds)
  ) {
    return kept;
  }

  // A sparse overlay has no pixels at an uncovered group. A render before
  // unmount must never borrow the last displayed group's data.
  const pixels =
    voxelManager ??
    (imageIds?.length === 0
      ? VoxelManager.createRLEVolumeVoxelManager<number>({
          dimensions: volume.dimensions,
          defaultValue: 0,
        })
      : volume.voxelManager);
  const view = Object.create(volume, {
    voxelManager: { value: pixels },
    imageIds: { value: imageIds ?? volume.imageIds },
    getCurrentDimensionGroupImageIds: {
      value: () => imageIds ?? volume.imageIds,
    },
    dimensionGroupNumber: { value: dimensionGroupNumber },
  }) as IImageVolume;

  views.set(dimensionGroupNumber, view);

  return view;
}

/** Keep a read at the same phase even if the volume moves before it finishes. */
export function getShownVolume(
  volume: IImageVolume,
  viewState: DimensionGroupViewState
): IImageVolume {
  return getDimensionGroupVolume(volume, {
    dimensionGroupNumber: getShownDimensionGroupNumber(viewState, volume),
  });
}

/**
 * Whether every image of the dimension group that a view of a dynamic volume
 * shows has arrived, so that no later delivery changes it. False for a volume
 * that is not dynamic.
 *
 * @param shownVolume - the volume at a dimension group (`getShownVolume`)
 */
export function isShownDimensionGroupLoaded(
  shownVolume: IImageVolume
): boolean {
  const group = getShownDimensionGroupNumber(undefined, shownVolume);

  return (
    !!group &&
    !!(shownVolume as IDynamicImageVolume).isDimensionGroupLoaded?.(group)
  );
}

/**
 * The image of each slice of a volume at the dimension group that a viewport
 * shows. A dimension group with fewer images than slices has `undefined` where it
 * has none, while `getShownVolume(...).imageIds` lists only its images.
 */
export function getShownSliceImageIds(
  volume: IImageVolume,
  viewState: DimensionGroupViewState | undefined
): (string | undefined)[] {
  const shown = getShownVolume(volume, viewState);
  const dimensionGroupNumber = getShownDimensionGroupNumber(viewState, volume);

  return dimensionGroupNumber
    ? ((shown as IDynamicImageVolume).getDimensionGroupSliceImageIds?.(
        dimensionGroupNumber
      ) ?? shown.imageIds)
    : shown.imageIds;
}

/** Sampling for display only. Public getImageData continues to see committed voxels. */
export function getRenderVolume(
  volume: IImageVolume,
  state: DimensionGroupViewState
): IImageVolume {
  const shown = getShownVolume(volume, state);
  const pixels = VoxelManager.forRender(shown.voxelManager);
  return pixels === shown.voxelManager
    ? shown
    : Object.create(shown, { voxelManager: { value: pixels } });
}

export function notifyDimensionGroup(
  viewport: { element: HTMLDivElement; id: string; renderingEngineId: string },
  volume: IDynamicImageVolume,
  state: DimensionGroupViewState
) {
  const detail: EventTypes.ViewportDimensionGroupChangedEventDetail = {
    element: viewport.element,
    viewportId: viewport.id,
    renderingEngineId: viewport.renderingEngineId,
    volumeId: volume.volumeId,
    dimensionGroupNumber: getShownDimensionGroupNumber(state, volume),
    numDimensionGroups: volume.numDimensionGroups,
    followsVolume: getOwnDimensionGroupNumber(state, volume) === undefined,
  };
  triggerEvent(
    viewport.element,
    Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
    detail
  );
  triggerEvent(eventTarget, Events.VIEWPORT_DIMENSION_GROUP_CHANGED, detail);
}
