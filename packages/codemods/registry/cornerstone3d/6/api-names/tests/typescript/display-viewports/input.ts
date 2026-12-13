import { display as frame, segmentation } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, segmentationId: string, i: number) {
  segmentation.config.visibility.setSegmentationRepresentationVisibility(viewport.id, { segmentationId }, false);
  segmentation.config.visibility.setSegmentIndexVisibility(viewport.id, { segmentationId }, i, true);
  segmentation.config.color.setSegmentIndexColor(viewport.id, segmentationId, i, [20,30,40,255]);
  const color = segmentation.config.color.getSegmentIndexColor(viewport.id, segmentationId, i);
  segmentation.activeSegmentation.setActiveSegmentation(viewport.id, segmentationId);
  segmentation.config.style.setStyle({ viewportId: viewport.id, segmentationId }, { fillAlpha: 0.6 });
  return color;
}
