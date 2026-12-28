import RenderBackends from '../../../enums/RenderBackends';
import type { IImageVolume, Point3 } from '../../../types';
import { getExactSliceAxis } from '../../../utilities/volumeSliceGeometry';
import {
  getRenderBackendForRenderMode,
  getRenderBackendSlotForRenderMode,
  getRenderSurfaceForRenderMode,
} from '../../helpers/renderBackendRegistry';
import type { RenderBackendSlot } from '../../helpers/renderBackendRegistry';
import type { BindingRole } from '../ViewportArchitectureTypes';
import { hasSlab } from './PlanarRenderPathDecisionService';
import { resolveSlabThickness } from './planarVolumeSliceBlendMode';
import type {
  PlanarEffectiveRenderMode,
  RenderPlanLayer,
  RenderPlanReason,
  RenderPlanReslice,
} from './PlanarViewportTypes';

/**
 * What the render plan reads of a layer drawn from a volume: the volume, the
 * slab thickness of the appearance that the layer draws, and the view plane
 * normal of the viewport.
 */
export type RenderPlanVolumeView = {
  volume: Pick<IImageVolume, 'direction' | 'spacing'>;
  preparedFrame?: boolean;
  slabThickness?: number;
  viewPlaneNormal?: Point3;
};

/**
 * The entry of one layer of a render plan. `reslice` follows the slot of
 * `registerRenderBackend()` that holds the render mode: `frame` is `'none'`
 * unless a prepared frame carries the grid it was cut from,
 * `gpuVolume` is `'texture3d'`, and `cpu` is read from the view plane normal
 * against the voxel grid of the volume and from the slab (`getCpuReslice`). `slab` is the
 * thickness of the slab of a layer drawn from a volume, 0 when the thickness
 * gives one sample along the normal (`hasSlab`). `draw` follows the surface of
 * the backend, and `backend` is that backend. A mode that no backend
 * registered reads as an image drawn by the GPU backend, as the surface of
 * such a mode defaults to the vtk.js canvas. `reason` is left out when there
 * is none.
 */
export function createRenderPlanLayer(
  displaySetId: string,
  role: BindingRole,
  renderMode: PlanarEffectiveRenderMode,
  reason: RenderPlanReason | undefined,
  volumeView?: RenderPlanVolumeView
): RenderPlanLayer {
  const slot = getRenderBackendSlotForRenderMode(renderMode) ?? 'frame';
  const slab = slot === 'frame' ? 0 : getSlab(volumeView);
  const layer: RenderPlanLayer = {
    displaySetId,
    role,
    reslice: getReslice(slot, volumeView, slab > 0),
    slab,
    draw:
      getRenderSurfaceForRenderMode(renderMode) === 'cpu' ? 'canvas' : 'webgl',
    backend: getRenderBackendForRenderMode(renderMode) ?? RenderBackends.GPU,
  };

  return reason ? { ...layer, reason } : layer;
}

/** How a layer drawn by the mode of a slot reads one plane. */
function getReslice(
  slot: RenderBackendSlot,
  volumeView: RenderPlanVolumeView | undefined,
  hasSlab: boolean
): RenderPlanReslice {
  if (slot === 'frame') {
    return volumeView?.preparedFrame
      ? getCpuReslice(volumeView, false)
      : 'none';
  }

  if (slot === 'gpuVolume') {
    return 'texture3d';
  }

  return getCpuReslice(volumeView, hasSlab);
}

/**
 * How the CPU reads one plane of a volume, by the axis of the voxel grid that
 * the view plane normal follows (`getExactSliceAxis`, the rule by which the
 * CPU sampler cuts a plane along the grid): the frame axis is the plane of
 * the images (`'none'`), another axis a plane across them (`'gather'`), and
 * no axis an oblique plane (`'resample'`). A slab along an axis is the
 * maximum, minimum or mean of gathered planes (`gatherVolumeSlice`), also in
 * the plane of the images (`'gather'`). With no volume or no normal the
 * plane is not known, and the general method stands for it.
 */
function getCpuReslice(
  volumeView: RenderPlanVolumeView | undefined,
  hasSlab: boolean
): RenderPlanReslice {
  if (!volumeView?.volume?.direction || !volumeView.viewPlaneNormal) {
    return 'resample';
  }

  const axis = getExactSliceAxis(
    volumeView.volume as IImageVolume,
    volumeView.viewPlaneNormal
  );

  if (axis === undefined) {
    return 'resample';
  }

  return axis === 2 && !hasSlab ? 'none' : 'gather';
}

/** The thickness of the slab of a layer drawn from a volume, or 0. */
function getSlab(volumeView: RenderPlanVolumeView | undefined): number {
  if (
    !volumeView?.volume?.spacing ||
    !hasSlab(volumeView.volume, volumeView.slabThickness)
  ) {
    return 0;
  }

  return resolveSlabThickness(volumeView.slabThickness);
}

/** Whether two entries of a render plan say the same. */
export function isSameRenderPlanLayer(
  a: RenderPlanLayer | undefined,
  b: RenderPlanLayer | undefined
): boolean {
  return (
    a?.displaySetId === b?.displaySetId &&
    a?.role === b?.role &&
    a?.reslice === b?.reslice &&
    a?.slab === b?.slab &&
    a?.draw === b?.draw &&
    a?.backend === b?.backend &&
    a?.reason === b?.reason
  );
}
