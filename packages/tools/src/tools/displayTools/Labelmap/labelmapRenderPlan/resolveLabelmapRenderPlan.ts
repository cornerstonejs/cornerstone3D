import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../../types/SegmentationStateTypes';
import getViewportLabelmapRenderMode from '../../../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import { canRenderVolumeViewportLabelmapAsImage } from '../../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';
import { createLabelmapRenderPlan } from './createLabelmapRenderPlan';
import { createVolumeLabelmapPlan } from './volumeLabelmapPlan';
import { createStackImageLabelmapPlan } from './stackImagePlan';
import { createVolumeSliceImageMapperPlan } from './volumeSliceImageMapperPlan';
import type {
  LabelmapRenderPlan,
  LabelmapRenderPlanRepresentation,
} from './types';

function resolveLabelmapRenderPlan({
  viewport,
  segmentation,
  representation,
}: {
  viewport: Types.IViewport;
  segmentation: Segmentation;
  representation: LabelmapRenderPlanRepresentation;
}): LabelmapRenderPlan {
  const { segmentationId, config } = representation;
  if (canRenderVolumeViewportLabelmapAsImage(viewport, segmentation)) {
    return createVolumeSliceImageMapperPlan({
      outlineAtImageEdges: true,
      renderMode: 'image',
      segmentation,
      segmentationId,
      viewport,
    });
  }

  const renderMode = getViewportLabelmapRenderMode(viewport);
  if (renderMode === 'unsupported') {
    return createLabelmapRenderPlan({
      kind: 'unsupported',
      renderMode,
      segmentationId,
      viewport,
    });
  }

  if (renderMode === 'volume') {
    return createVolumeLabelmapPlan({
      config,
      renderMode,
      segmentation,
      segmentationId,
      viewport,
    });
  }

  return createStackImageLabelmapPlan({
    renderMode,
    segmentationId,
    viewport,
  });
}

export { resolveLabelmapRenderPlan };
