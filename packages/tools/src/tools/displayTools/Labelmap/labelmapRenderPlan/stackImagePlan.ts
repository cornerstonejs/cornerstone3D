import type { Types, PlanarViewport } from '@cornerstonejs/core';
import type { ViewportLabelmapRenderMode } from '../../../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import { getCurrentLabelmapImageIdsForViewport } from '../../../../stateManagement/segmentation/getCurrentLabelmapImageIdForViewport';
import {
  getCurrentStackLabelmapImages,
  syncStackLabelmapActors,
} from '../syncStackLabelmapActors';
import { createLabelmapRenderPlan } from './createLabelmapRenderPlan';
import type { LabelmapRenderPlan } from './types';

function createStackImageLabelmapPlan({
  renderMode,
  segmentationId,
  viewport,
}: {
  renderMode: ViewportLabelmapRenderMode;
  segmentationId: string;
  viewport: Types.IViewport;
}): LabelmapRenderPlan {
  return createLabelmapRenderPlan({
    kind: 'legacy-stack-image',
    renderMode,
    segmentationId,
    updateAfterMount: false,
    viewport,
    canRenderCurrentViewport: () =>
      hasCurrentStackLabelmapImageIds(viewport, segmentationId),
    getExpectedRepresentationUIDs: () =>
      getExpectedStackLabelmapRepresentationUIDs(viewport, segmentationId),
    mount: () => mountStackLabelmapActors(viewport, segmentationId),
    update: () =>
      syncStackLabelmapActors(viewport as PlanarViewport, segmentationId),
  });
}

function hasCurrentStackLabelmapImageIds(
  viewport: Types.IViewport,
  segmentationId: string
): boolean {
  return !!getCurrentLabelmapImageIdsForViewport(viewport, segmentationId)
    ?.length;
}

function getExpectedStackLabelmapRepresentationUIDs(
  viewport: Types.IViewport,
  segmentationId: string
): string[] {
  return getCurrentStackLabelmapImages(viewport, segmentationId).map(
    ({ representationUID }) => representationUID
  );
}

async function mountStackLabelmapActors(
  viewport: Types.IViewport,
  segmentationId: string
): Promise<void> {
  await syncStackLabelmapActors(viewport as PlanarViewport, segmentationId);
}

export { createStackImageLabelmapPlan };
