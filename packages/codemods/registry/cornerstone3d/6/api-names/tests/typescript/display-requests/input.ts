import { segmentation as masks, Enums } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, id: string) {
  const pane = viewport.id;
  masks.addSegmentationRepresentations(viewport.id, [{ segmentationId: id, type: Enums.SegmentationRepresentations.Labelmap }]);
  masks.addContourRepresentationToViewport(pane, [{ segmentationId: id }]);
  masks.config.style.setRenderInactiveSegmentations(viewport.id, false);
  const inactive = masks.config.style.getRenderInactiveSegmentations(viewport.id);
  masks.config.style.setStyle({type: Enums.SegmentationRepresentations.Contour}, {outlineWidth: 4});
  const contour = masks.config.style.getStyle({segmentationId: id, type: Enums.SegmentationRepresentations.Contour});
}
