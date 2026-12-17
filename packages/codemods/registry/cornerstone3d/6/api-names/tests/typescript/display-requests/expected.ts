import { segmentation as masks, Enums, context } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, id: string) {
  const pane = viewport.id;
  masks.get(id)?.display.forViewport(viewport).setRepresentation(Enums.SegmentationRepresentations.Labelmap);
  masks.get(id)?.display.forViewport(viewport).setRepresentation('Contour');
  context.forViewport(viewport).configure({ renderInactiveSegmentations: false });
  const inactive = context.forViewport(viewport).renderInactiveSegmentations;
  masks.setDefaultStyle(Enums.SegmentationRepresentations.Contour, {outlineWidth: 4});
  const contour = masks.get(id)?.display.getStyle(Enums.SegmentationRepresentations.Contour);
}
