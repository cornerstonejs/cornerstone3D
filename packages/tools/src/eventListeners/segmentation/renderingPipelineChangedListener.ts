import type { PlanarViewport } from '@cornerstonejs/core';
import { getEnabledElementByIds } from '@cornerstonejs/core';
import { segmentationRenderingEngine } from '../../stateManagement/segmentation/SegmentationRenderingEngine';
import { getSegmentationRepresentations } from '../../stateManagement/segmentation/getSegmentationRepresentation';

/**
 * Listens to the core RENDERING_PIPELINE_CHANGED event, fired after a viewport
 * rebuilds its render paths in place (live render-backend switch, a slab or a
 * dimension group that moves to another path). The rebuild
 * replaces the viewport's actors, so any segmentation representations mounted
 * on it must be re-reconciled and restyled against the new actor instances --
 * without this, remounted labelmap overlays render unstyled: invisible, or
 * black over the picture. The viewport holds its draws until they are.
 * @param evt - The RENDERING_PIPELINE_CHANGED event object
 */
const renderingPipelineChangedListener = function (evt: CustomEvent): void {
  const { viewportId, renderingEngineId } = evt.detail ?? {};
  const viewport =
    viewportId &&
    getEnabledElementByIds(viewportId, renderingEngineId)?.viewport;

  if (!viewport || !getSegmentationRepresentations(viewport)?.length) {
    return;
  }

  const release = (viewport as Partial<PlanarViewport>).holdDraws?.();

  void segmentationRenderingEngine.renderNow(viewport).finally(release);
};

export default renderingPipelineChangedListener;
