import type { Types } from '@cornerstonejs/core';
import { getEnabledElementByViewportId } from '@cornerstonejs/core';

import type { LabelmapRepresentation } from '../../../types/SegmentationStateTypes';

import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import SegmentationRepresentations from '../../../enums/SegmentationRepresentations';
import { getLabelmapActorEntries } from '../../../stateManagement/segmentation/helpers/getSegmentationActor';
import {
  generatedLabelmapFor,
  usesGeneratedLabelmap,
} from '../../../stateManagement/segmentation/generatedLabelmaps';
import { triggerSegmentationRender } from '../../../stateManagement/segmentation/SegmentationRenderingEngine';
import { removeRetiredMaskVolumes } from '../../../stateManagement/segmentation/labelmapModel/maskImageLifetime';
import onLabelmapSegmentationDataModified from '../../../eventListeners/segmentation/labelmap/onLabelmapSegmentationDataModified';
import type { SegmentationDataModifiedEventType } from '../../../types/EventTypes';
import { defaultSegmentationStateManager } from '../../../stateManagement/segmentation/SegmentationStateManager';
import {
  removeLabelmapRepresentationFromViewport,
  resolveLabelmapRenderPlan,
} from './labelmapRenderPlan';
import {
  MAX_NUMBER_COLORS,
  setLabelmapColorAndOpacity,
} from './labelmapActorStyle';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.displayTools.Labelmap.labelmapDisplay'
);

export { MAX_NUMBER_COLORS };

/**
 * For each viewport, and for each segmentation, set the segmentation for the viewport's enabled element
 * Initializes the global and viewport specific state for the segmentation in the
 * SegmentationStateManager.
 * @param toolGroup - the tool group that contains the viewports
 * @param segmentationId - The id of the segmentation
 * @param renderImmediate - If true, there will be a render call after the labelmap is removed
 */
function removeRepresentation(
  viewportId: string | Types.IViewport,
  segmentationId: string,
  renderImmediate = false
): void {
  const viewport =
    typeof viewportId === 'string'
      ? getEnabledElementByViewportId(viewportId)?.viewport
      : viewportId;
  if (!viewport) return;

  removeLabelmapRepresentationFromViewport(viewport, segmentationId);

  if (!renderImmediate) {
    return;
  }

  viewport.render();
}

/**
 * It takes the enabled element, the segmentation Id, and the configuration, and
 * it sets the segmentation for the enabled element as a labelmap
 * @param enabledElement - The cornerstone enabled element
 * @param segmentationId - The id of the segmentation to be rendered.
 * @param configuration - The configuration object for the labelmap.
 * @returns 'pending' when a conversion runs, which renders the viewport again.
 */
async function render(
  viewport: Types.IViewport,
  representation: LabelmapRepresentation
): Promise<void | 'pending'> {
  const { segmentationId } = representation;

  const segmentation = getSegmentation(segmentationId);

  if (!segmentation) {
    cs3dLogger.warn(
      'No segmentation found for segmentationId: ',
      segmentationId
    );
    return;
  }

  let labelmapData =
    segmentation.representationData[SegmentationRepresentations.Labelmap];

  let labelmapActorEntries = getLabelmapActorEntries(viewport, segmentationId);
  let pending: 'pending' | undefined;

  if (usesGeneratedLabelmap(segmentation)) {
    const result = generatedLabelmapFor(
      segmentationId,
      viewport,
      (viewports, replaced) =>
        onLabelmapGenerated(segmentationId, viewports, replaced)
    );
    pending = result.pending ? 'pending' : undefined;
    labelmapData = result.data;
    if (!labelmapData && labelmapActorEntries?.length) {
      // The actors show another phase.
      removeRepresentation(viewport, segmentationId, true);
    }
  }
  if (!labelmapData) return pending;

  const renderPlan = resolveLabelmapRenderPlan({
    viewport,
    segmentation,
    representation,
  });

  if (renderPlan.kind === 'unsupported') {
    if (labelmapActorEntries?.length) {
      renderPlan.remove();
    }

    return;
  }

  labelmapActorEntries = await renderPlan.reconcile({
    actorEntries: labelmapActorEntries,
    labelMapData: labelmapData,
  });

  // The volume of a labelmap that this one replaced has no actor now.
  removeRetiredMaskVolumes();

  if (!labelmapActorEntries?.length) {
    return pending;
  }

  for (const labelmapActorEntry of labelmapActorEntries) {
    // call the function to set the color and opacity
    setLabelmapColorAndOpacity(viewport, labelmapActorEntry, representation);
  }
  return pending;
}

function onLabelmapGenerated(
  segmentationId: string,
  viewports: Types.IViewport[],
  replaced: boolean
): void {
  for (const viewport of viewports)
    defaultSegmentationStateManager.updateLabelmapSegmentationImageReferences(
      viewport,
      segmentationId
    );
  if (replaced) {
    // The actors are there already. Refresh them as after a brush stroke, but
    // tell no application of an edit.
    onLabelmapSegmentationDataModified({
      detail: { segmentationId },
    } as SegmentationDataModifiedEventType);
  }
  viewports.forEach(triggerSegmentationRender);
}

/**
 * Function to call when segmentation representation is updated
 *
 * @param viewport
 * @returns
 */
function getUpdateFunction(
  _viewport: Types.IViewport
): (segmentationId: string) => Promise<void> | null {
  return;
}

export default {
  getUpdateFunction,
  render,
  removeRepresentation,
};

export { render, removeRepresentation };
