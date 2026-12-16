import { display as frame, segmentation, context } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, segmentationId: string, i: number) {
  segmentation.config.visibility.setSegmentationRepresentationVisibility(viewport.id, { segmentationId }, false);
  segmentation.config.visibility.setSegmentIndexVisibility(viewport.id, { segmentationId }, i, true);
  segmentation.get(segmentationId)?.segment(i)?.display.forViewport(viewport).setStyle({ color: [20,30,40,255] });
  const color = segmentation.get(segmentationId)?.segment(i)?.display.forViewport(viewport).getColor();
  context.forViewport(viewport).configure({ activeSegmentationId: segmentationId });
  segmentation.get(segmentationId)?.display.forViewport(viewport).setStyle({ fillAlpha: 0.6 });
  return color;
}
