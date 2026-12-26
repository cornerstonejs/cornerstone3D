import BlendModes from '../../../enums/BlendModes';
import {
  INTERACTIVE_MIP_SAMPLES_PER_VOXEL,
  OBLIQUE_SAMPLES_PER_VOXEL,
} from '../../../utilities/slabSampling';
import { getExactSliceAxis } from '../../../utilities/volumeSliceGeometry';
import { hasSlab } from './PlanarRenderPathDecisionService';
import type { PlanarVtkGpuVolumeSliceRendering } from './planarRuntimeTypes';

const ROTATION_IDLE_MS = 150;

/**
 * A full-volume oblique MIP can take thousands of texture reads per pixel.
 * Keep a single wheel step at full quality. During a run of steps, increase
 * only the distance between samples along the ray. The last step schedules
 * one full-quality draw, owned by this mount of the volume.
 */
export function createMipInteraction(
  rendering: PlanarVtkGpuVolumeSliceRendering,
  requestRender: () => void
) {
  let lastStep = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { mapper, imageVolume } = rendering;

  function isMip(appearance: typeof rendering.appearance) {
    return (
      !rendering.isSegmentationOverlay &&
      appearance?.blendMode === BlendModes.MAXIMUM_INTENSITY_BLEND &&
      hasSlab(imageVolume, appearance.slabThickness)
    );
  }

  function endPreview() {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    mapper.set({ interactiveMIP: false }, true);
    rendering.sampleDistanceLod = 1;
  }

  function cancel() {
    lastStep = -Infinity;
    endPreview();
  }

  function request() {
    if (!isMip(rendering.appearance)) return;
    const now = performance.now();
    const elapsed = now - lastStep;
    lastStep = now;
    const normal = mapper.getSlicePlane()?.getNormal();
    // An axis-aligned projection already reads once per voxel.
    if (
      elapsed > ROTATION_IDLE_MS ||
      !normal ||
      getExactSliceAxis(imageVolume, normal) !== undefined
    ) {
      endPreview();
      return;
    }
    if (timer === undefined) {
      mapper.set({ interactiveMIP: true }, true);
      rendering.sampleDistanceLod =
        OBLIQUE_SAMPLES_PER_VOXEL / INTERACTIVE_MIP_SAMPLES_PER_VOXEL;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      cancel();
      requestRender();
    }, ROTATION_IDLE_MS);
  }

  return {
    request,
    cancel,
    onAppearanceChange(appearance: typeof rendering.appearance) {
      if (!isMip(appearance)) cancel();
    },
  };
}
