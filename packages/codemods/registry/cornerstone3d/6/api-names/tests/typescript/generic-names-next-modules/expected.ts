import {
  isPlanarVolumeViewport as isPlanarNextVolumeViewport,
  type PlanarVolumeViewport as PlanarNextVolumeViewport,
} from '@cornerstonejs/tools/tools/displayTools/Labelmap/labelmapRenderPlan/planarVolumeLabelmap';
import {
  addLabelmapToVolume3DNextViewport,
  isVolume3DNextViewport as isVolume3D,
} from '@cornerstonejs/tools/tools/displayTools/Labelmap/labelmapRenderPlan/volume3DNextLabelmap';
import { addLabelmapToVolume3DViewport } from '@cornerstonejs/tools/tools/displayTools/Labelmap/labelmapRenderPlan/volume3DLabelmap';
import type { Types } from '@cornerstonejs/core';

export function mount(viewport: Types.IViewport) {
  if (isPlanarNextVolumeViewport(viewport)) {
    return (viewport as PlanarNextVolumeViewport).id;
  }

  return isVolume3D(viewport)
    ? (addLabelmapToVolume3DNextViewport ?? addLabelmapToVolume3DViewport)
    : undefined;
}
