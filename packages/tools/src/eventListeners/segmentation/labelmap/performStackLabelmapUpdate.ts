import type { PlanarViewport, Types } from '@cornerstonejs/core';
import { SegmentationRepresentations } from '../../../enums';
import { getSegmentationRepresentations } from '../../../stateManagement/segmentation/getSegmentationRepresentation';
import { syncStackLabelmapActors } from '../../../tools/displayTools/Labelmap/syncStackLabelmapActors';

/** The caller already selected stack panes. Keep the actual pane all the way to its actors. */
export function performStackLabelmapUpdate({
  viewports,
  segmentationId,
}: {
  viewports: Types.IViewport[];
  segmentationId: string;
}): void {
  for (const viewport of viewports) {
    if (
      !getSegmentationRepresentations(viewport, {
        segmentationId,
        type: SegmentationRepresentations.Labelmap,
      }).length
    )
      continue;
    const planar = viewport as PlanarViewport;
    if (planar.getCurrentImageId)
      syncStackLabelmapActors(planar, segmentationId);
  }
}
