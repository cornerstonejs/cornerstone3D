import { display as frame, segmentation } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

function setup(viewport: Types.IViewport, segmentationId: string, i: number) {
  segmentation.config.visibility.setSegmentationRepresentationVisibility(viewport.id, { segmentationId }, false);
  segmentation.config.visibility.setSegmentIndexVisibility(viewport.id, { segmentationId }, i, true);
  frame.forViewport(viewport).setStyle({ segmentationId, segmentIndex: i }, { color: [20,30,40,255] });
  const color = frame.forViewport(viewport).getSegmentColor({ segmentationId, segmentIndex: i });
  frame.forViewport(viewport).configure({ activeSegmentationId: segmentationId });
  frame.forViewport(viewport).setStyle({ segmentationId }, { fillAlpha: 0.6 });
  return color;
}
