import { Enums as csEnums, type RenderingEngine, type Types, type VolumeViewport3D } from '@cornerstonejs/core';
import { segmentation, Enums } from '@cornerstonejs/tools';

const axialId = 'CT_AXIAL';
const threeDId = 'CT_3D';

export async function run(engine: RenderingEngine, elements: HTMLDivElement[], id: string) {
  engine.setViewports([
    { viewportId: axialId, type: csEnums.ViewportType.STACK, element: elements[0] },
    { viewportId: threeDId, type: csEnums.ViewportType.VOLUME_3D, element: elements[1] },
  ]);
  const axial = engine.getViewport(axialId);
  const threeD = engine.getViewport(threeDId) as Types.IVolumeViewport;
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(threeD).setRepresentation(type)
  // A 3D viewport shows it only as a surface: segmentation.get(id)?.display.forViewport(threeD).setRepresentation('Surface')
  // 5.x added this segmentation here as a Contour. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(threeD).setRepresentation(type)
  // A 3D viewport shows it only as a surface: segmentation.get(id)?.display.forViewport(threeD).setRepresentation('Surface')
  // 5.x added this segmentation here as a Surface. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(threeD).setRepresentation(type)
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(axial).setRepresentation(type)
}

export function more(engine: RenderingEngine, id: string, kind: string) {
  const view = engine.getViewport('CT_3D');
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(view).setRepresentation(type)
  // A 3D viewport shows it only as a surface: segmentation.get(id)?.display.forViewport(view).setRepresentation('Surface')
  // 5.x added this segmentation here with the type in `kind`. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(view).setRepresentation(type)
}

export function typed(volume: Types.IVolumeViewport, stack: Types.IStackViewport, scene: VolumeViewport3D, id: string) {
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(volume).setRepresentation(type)
  // If this is a 3D viewport, it shows the segmentation only as a surface: segmentation.get(id)?.display.forViewport(volume).setRepresentation('Surface')
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(stack).setRepresentation(type)
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: segmentation.get(id)?.display.forViewport(scene).setRepresentation(type)
  // A 3D viewport shows it only as a surface: segmentation.get(id)?.display.forViewport(scene).setRepresentation('Surface')
}
