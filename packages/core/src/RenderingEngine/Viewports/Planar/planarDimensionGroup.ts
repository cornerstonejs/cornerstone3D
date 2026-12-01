import type { IDynamicImageVolume, IImageVolume } from '../../../types';
import type { PlanarViewState } from './PlanarViewportTypes';

type DimensionGroupViewState = Pick<PlanarViewState, 'dimensionGroupNumber'>;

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
    !dimensionGroupNumber ||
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

  if (
    !dimensionGroupNumber ||
    dimensionGroupNumber ===
      (volume as IDynamicImageVolume).dimensionGroupNumber
  ) {
    return volume;
  }

  const voxelManager = (
    volume.voxelManager as DimensionGroupVoxelManagers | undefined
  )?.getDimensionGroupVoxelManager?.(dimensionGroupNumber);

  if (!voxelManager) {
    return volume;
  }

  let views = dimensionGroupVolumes.get(volume);

  if (!views) {
    views = new Map();
    dimensionGroupVolumes.set(volume, views);
  }

  const kept = views.get(dimensionGroupNumber);

  if (kept?.voxelManager === voxelManager) {
    return kept;
  }

  const view = Object.create(volume, {
    voxelManager: { value: voxelManager },
    dimensionGroupNumber: { value: dimensionGroupNumber },
  }) as IImageVolume;

  views.set(dimensionGroupNumber, view);

  return view;
}
