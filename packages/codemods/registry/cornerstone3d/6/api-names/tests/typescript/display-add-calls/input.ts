import { segmentation, Enums } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';

export async function show(viewport: Types.IViewport, id: string, kind: string, ready: boolean) {
  await segmentation.addSegmentationRepresentations(viewport.id, [
    { segmentationId: id, type: Enums.SegmentationRepresentations.Labelmap },
  ]);
  segmentation.addSegmentationRepresentations(viewport.id, [{ segmentationId: id, type: 'Contour' }]); // outline
  segmentation.addSegmentationRepresentations(viewport.id, [{ segmentationId: id, type: kind }]);
  if (ready) segmentation.addSurfaceRepresentationToViewport(viewport.id, [{ segmentationId: id }]);
  segmentation.addLabelmapRepresentationToViewport(viewport.id, [{ segmentationId: id }]); viewport.render();
}
