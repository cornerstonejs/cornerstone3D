import { convertOnce } from '../../../display/conversion';
import type { Types } from '@cornerstonejs/core';
import {
  Enums as CoreEnums,
  eventTarget,
  getEnabledElementByViewportId,
} from '@cornerstonejs/core';

import type { LabelmapRepresentation } from '../../../types/SegmentationStateTypes';

import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import SegmentationRepresentations from '../../../enums/SegmentationRepresentations';
import { getLabelmapActorEntries } from '../../../stateManagement/segmentation/helpers/getSegmentationActor';
import { getPolySeg } from '../../../config';
import { computeAndAddRepresentation } from '../../../utilities/segmentation/computeAndAddRepresentation';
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
const unsupportedImageMapperStates = new Map<string, string>();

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
  clearUnsupportedImageMapperError(
    typeof viewportId === 'string' ? viewportId : viewportId.id,
    segmentationId
  );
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
 */
async function render(
  viewport: Types.IViewport,
  representation: LabelmapRepresentation
): Promise<void> {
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

  if (!labelmapData) {
    const type = SegmentationRepresentations.Labelmap;
    const polySeg = getPolySeg();
    if (!polySeg?.canComputeRequestedRepresentation(segmentationId, type))
      return;
    labelmapData = await convertOnce(segmentationId, type, (current) =>
      computeAndAddRepresentation(
        segmentationId,
        type,
        () =>
          polySeg.computeLabelmapData(segmentationId, {
            viewport,
            isCurrent: current,
          }),
        undefined,
        current
      )
    );
    if (!labelmapData || viewport.isDestroyed) return;
    defaultSegmentationStateManager.updateLabelmapSegmentationImageReferences(
      viewport,
      segmentationId
    );
  }

  const renderPlan = resolveLabelmapRenderPlan({
    viewport,
    segmentation,
    representation,
  });

  if (renderPlan.kind === 'unsupported') {
    if (labelmapActorEntries?.length) {
      renderPlan.remove();
    }

    if (renderPlan.unsupportedStateKey) {
      reportUnsupportedImageMapperError(
        viewport.id,
        segmentationId,
        renderPlan.unsupportedStateKey
      );
    }

    return;
  }

  clearUnsupportedImageMapperError(viewport.id, segmentationId);

  labelmapActorEntries = await renderPlan.reconcile({
    actorEntries: labelmapActorEntries,
    labelMapData: labelmapData,
  });

  if (!labelmapActorEntries?.length) {
    return;
  }

  for (const labelmapActorEntry of labelmapActorEntries) {
    // call the function to set the color and opacity
    setLabelmapColorAndOpacity(viewport, labelmapActorEntry, representation);
  }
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

function getUnsupportedImageMapperStateKey(
  viewportId: string,
  segmentationId: string
): string {
  return `${viewportId}:${segmentationId}`;
}

function clearUnsupportedImageMapperError(
  viewportId: string,
  segmentationId: string
): void {
  unsupportedImageMapperStates.delete(
    getUnsupportedImageMapperStateKey(viewportId, segmentationId)
  );
}

function reportUnsupportedImageMapperError(
  viewportId: string,
  segmentationId: string,
  stateKey: string
): void {
  const cacheKey = getUnsupportedImageMapperStateKey(
    viewportId,
    segmentationId
  );
  const previousStateKey = unsupportedImageMapperStates.get(cacheKey);

  if (previousStateKey === stateKey) {
    return;
  }

  unsupportedImageMapperStates.set(cacheKey, stateKey);

  eventTarget.dispatchEvent(
    new CustomEvent(CoreEnums.Events.ERROR_EVENT, {
      detail: {
        type: 'Segmentation',
        message:
          'Labelmap image-mapper rendering is only supported on legacy orthographic single-slice volume viewports.',
      },
      cancelable: true,
    })
  );
}

export default {
  getUpdateFunction,
  render,
  removeRepresentation,
};

export { render, removeRepresentation };
