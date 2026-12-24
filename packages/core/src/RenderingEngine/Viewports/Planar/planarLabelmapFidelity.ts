import type { FidelityDisplay } from '../../helpers/fidelityIndicator/displaySpacingOfViewport';
import { fidelityLinesFromBindings } from '../../helpers/fidelityIndicator/collectFidelityLines';
import {
  type FidelityLine,
  isReduced,
  reductionFactorsOf,
} from '../../helpers/fidelityIndicator/fidelityIndicatorState';
import type { MountedRendering } from '../ViewportArchitectureTypes';
import type { PlanarVtkGpuVolumeSliceRendering } from './planarRuntimeTypes';

/**
 * A line for each reduced labelmap while the acquired frame shows
 * (FIDELITY-STATE-9). The frame draws the source at full resolution, and a
 * labelmap with a reduced texture can then draw a contour of a nearby slice
 * on it. Over the reduced volume slice, the source line already reports the
 * reduction, so a labelmap adds no line there.
 *
 * @param mounted - Every rendering that the display sets keep mounted.
 */
export function getReducedLabelmapLines(
  display: FidelityDisplay | undefined,
  mounted: MountedRendering[]
): FidelityLine[] {
  const renderings = mounted as Partial<PlanarVtkGpuVolumeSliceRendering>[];

  if (!renderings.some((rendering) => rendering.showsAcquiredFrame)) {
    return [];
  }

  const labelmaps = renderings.filter(
    ({ isSegmentationOverlay, voxelQuality, fullGrid }) =>
      isSegmentationOverlay &&
      voxelQuality &&
      fullGrid &&
      isReduced(reductionFactorsOf(voxelQuality.grid, fullGrid))
  );

  return fidelityLinesFromBindings(
    display,
    labelmaps.map((rendering) => ({
      record: rendering.voxelQuality,
      fullGrid: rendering.fullGrid,
      reductionCause: rendering.reductionCause,
      label: 'Labelmap',
    }))
  );
}
