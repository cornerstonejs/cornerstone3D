import { display, segmentation as masks, Enums } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, id: string) {
  const pane = viewport.id;
  display.forViewport(viewport).setRepresentation({ segmentationId: id }, Enums.SegmentationRepresentations.Labelmap);
  display.forViewport(viewport).setRepresentation({ segmentationId: id }, 'Contour');
  display.forViewport(viewport).configure({ renderInactiveSegmentations: false });
  const inactive = display.forViewport(viewport).renderInactiveSegmentations;
  display.setStyle(Enums.SegmentationRepresentations.Contour, {outlineWidth: 4});
  const contour = display.getStyle({ segmentationId: id }, Enums.SegmentationRepresentations.Contour);
}
