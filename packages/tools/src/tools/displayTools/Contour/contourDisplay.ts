import type { Types } from '@cornerstonejs/core';
import { getEnabledElementByViewportId } from '@cornerstonejs/core';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import type { ContourRepresentation } from '../../../types/SegmentationStateTypes';
import { removeContourCuts, updateContourCuts } from './contourCuts';

function removeRepresentation(
  pane: string | Types.IViewport,
  segmentationId: string,
  renderImmediate = false
): void {
  removeContourCuts(pane, segmentationId);
  if (renderImmediate) {
    const viewport =
      typeof pane === 'string'
        ? getEnabledElementByViewportId(pane)?.viewport
        : pane;
    viewport?.render();
  }
}

/** The contour tools draw stored contours, in every viewport that shows them
 * (`contourDrawers`). Cross-sections and derived contours share a per-plane
 * cache and never enter annotation state. */
async function render(
  viewport: Types.IViewport,
  { segmentationId }: ContourRepresentation
) {
  const mask = getSegmentation(segmentationId);
  if (
    mask?.representationData.Contour?.geometryIds?.length ||
    mask?.sourceRepresentation === 'Surface' ||
    mask?.sourceRepresentation === 'Labelmap'
  ) {
    void updateContourCuts(viewport, segmentationId);
  }
}

export default {
  getUpdateFunction: () => undefined,
  render,
  removeRepresentation,
};
