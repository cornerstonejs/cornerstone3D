import { segmentation, Enums } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

export async function show(viewport: Types.IViewport, id: string, kind: string, ready: boolean) {
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(viewport).setRepresentation(type)
  // If this is a 3D viewport, it shows the segmentation only as a surface: segmentation.get(id)?.display.forViewport(viewport).setRepresentation('Surface')
  // 5.x added this segmentation here as a Contour. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(viewport).setRepresentation(type)
  // If this is a 3D viewport, it shows the segmentation only as a surface: segmentation.get(id)?.display.forViewport(viewport).setRepresentation('Surface') // outline
  // 5.x added this segmentation here with the type in `kind`. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(viewport).setRepresentation(type)
  if (ready) {
    // 5.x added this segmentation here as a Surface. 6.0 draws it in every viewport in scope.
    // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(viewport).setRepresentation(type)
  }
  segmentation.addLabelmapRepresentationToViewport(viewport.id, [{ segmentationId: id }]); viewport.render();
}
