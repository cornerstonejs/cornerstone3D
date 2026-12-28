import type {
  IImageVolume,
  VoxelGrid,
  VoxelQualityRecord,
  VoxelStatistic,
} from '../../types';
import type { DataAddOptions } from './ViewportArchitectureTypes';
import { isShownDimensionGroupLoaded } from './volumeDimensionGroup';

/**
 * Whether the load of a volume continues, so that a later delivery replaces
 * the data that it shows now.
 */
export function isVolumeLoading(imageVolume: unknown): boolean {
  return (
    (imageVolume as { loadStatus?: { loading?: boolean } })?.loadStatus
      ?.loading === true
  );
}

/**
 * Whether a later delivery replaces the data that a pane shows of a volume: the
 * load continues, and of a dynamic volume the dimension group of the pane is not
 * complete yet.
 *
 * @param shownVolume - the volume at the dimension group that the pane shows
 *   (`getShownVolume`)
 */
export function isShownDataLoading(shownVolume: IImageVolume): boolean {
  return (
    isVolumeLoading(shownVolume) && !isShownDimensionGroupLoaded(shownVolume)
  );
}

/**
 * Whether a later delivery or fill replaces the data that a volume binding
 * shows: a delivery is to come (`isShownDataLoading`), or slices of the bound
 * texture wait for the budgeted fill and show 0 (FIDELITY-STATE-11). The fill
 * ends with no volume event, so a reader calls this at each read of the
 * fidelity.
 */
export function isBindingPending(
  shownVolume: IImageVolume,
  texture: { isFillPending?: () => boolean } | undefined
): boolean {
  return isShownDataLoading(shownVolume) || texture?.isFillPending?.() === true;
}

/** The grid and the statistic of the base texture that a mapper holds. */
export type BoundGrid = { grid: VoxelGrid; statistic: VoxelStatistic };

/**
 * Whether a binding is a segmentation overlay, which the fidelity ignores
 * (FIDELITY-STATE-9). Render paths set `excludeFromFidelity` from it.
 */
export function isSegmentationOverlayData(
  payload: { reference?: { kind?: string } },
  options: DataAddOptions | undefined
): boolean {
  return (
    options?.role === 'overlay' && payload.reference?.kind === 'segmentation'
  );
}

/**
 * The record of the grid that the mapper holds, not of the strategy that the
 * texture set offers now: an evicted set offers no binding while the mapper
 * still draws its texture. A reduced texture fills by box average from the
 * source, so its grid needs no representation of its own. With no bound grid,
 * the render reads the composite at full resolution.
 */
export function readBoundQuality(
  imageVolume: IImageVolume,
  boundGrid: BoundGrid | undefined
): VoxelQualityRecord | undefined {
  return boundGrid
    ? imageVolume.getGridQuality(boundGrid.grid, boundGrid.statistic)
    : imageVolume.getVoxelQuality();
}
