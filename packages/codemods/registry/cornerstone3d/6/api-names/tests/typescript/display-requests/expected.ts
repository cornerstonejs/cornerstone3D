import { segmentation as masks, Enums, context } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, id: string) {
  const pane = viewport.id;
  // 5.x added this segmentation here as a Labelmap. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: masks.get(id)?.display.forViewport(viewport).setRepresentation(type)
  // If this is a 3D viewport, it shows the segmentation only as a surface: masks.get(id)?.display.forViewport(viewport).setRepresentation('Surface')
  // 5.x added this segmentation here as a Contour. 6.0 draws it in every viewport in scope.
  // Only if this viewport needs another type: masks.get(id)?.display.forViewport(viewport).setRepresentation(type)
  // If this is a 3D viewport, it shows the segmentation only as a surface: masks.get(id)?.display.forViewport(viewport).setRepresentation('Surface')
  context.forViewport(viewport).configure({ renderInactiveSegmentations: false });
  const inactive = context.forViewport(viewport).renderInactiveSegmentations;
  masks.setDefaultStyle(Enums.SegmentationRepresentations.Contour, {outlineWidth: 4});
  const contour = masks.get(id)?.display.getStyle(Enums.SegmentationRepresentations.Contour);
}
