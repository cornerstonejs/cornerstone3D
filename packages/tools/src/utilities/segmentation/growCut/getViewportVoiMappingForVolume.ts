import { cache, utilities as csUtils } from '@cornerstonejs/core';
import type { PlanarViewport, Types } from '@cornerstonejs/core';

export type ViewportVoiMappingForTool = {
  voiRange: { lower: number; upper: number };
  VOILUTFunction?: string;
  voiLUT?: Types.CPUFallbackLUT;
  /** Viewport invert flag (e.g. PET AC). Needed so display luma inverse-maps to the right raw end. */
  invert?: boolean;
};

type PlanarVoiAppearance = {
  voiRange?: { lower: number; upper: number };
  voiLUTFunction?: string;
  invert?: boolean;
};

/**
 * Reads the VOI range, the VOI LUT function and the invert flag that a planar
 * viewport shows, for intensity mapping: those of the display set of a
 * volume, or of the source when no volume id is given or the viewport does
 * not show that volume. They come from the appearance of the display set,
 * and from the defaults of its data where the appearance does not set them.
 * Null for a viewport that keeps no VOI of a display set, as a 3D viewport.
 */
export function getViewportVoiMappingForVolume(
  viewport: Types.IViewport,
  volumeId?: string
): ViewportVoiMappingForTool | null {
  if (!csUtils.viewportSupportsDisplaySetAppearance(viewport)) {
    return null;
  }

  const planarViewport = viewport as typeof viewport &
    Pick<
      PlanarViewport,
      'getDisplaySetIdForVolumeId' | 'getVOILUTState' | 'getCurrentImageId'
    >;
  const displaySetId =
    (volumeId && planarViewport.getDisplaySetIdForVolumeId(volumeId)) ||
    viewport.getSourceDisplaySetId();

  if (!displaySetId) {
    return null;
  }

  const appearance = viewport.getEffectiveDisplaySetAppearance(displaySetId) as
    | PlanarVoiAppearance
    | undefined;
  const voiRange = appearance?.voiRange;

  if (
    typeof voiRange?.lower !== 'number' ||
    typeof voiRange?.upper !== 'number'
  ) {
    return null;
  }

  // Only a sequence in the display set's effective VOI state affects the tool.
  const state = planarViewport.getVOILUTState?.(displaySetId);
  const imageId = state?.voiLUTSequenceApplied
    ? planarViewport.getCurrentImageId?.({ volumeId })
    : undefined;

  return {
    voiLUT: imageId ? cache.getImage(imageId)?.voiLUT : undefined,
    voiRange: { lower: voiRange.lower, upper: voiRange.upper },
    VOILUTFunction: state?.VOILUTFunction ?? appearance?.voiLUTFunction,
    invert: appearance?.invert === true,
  };
}
