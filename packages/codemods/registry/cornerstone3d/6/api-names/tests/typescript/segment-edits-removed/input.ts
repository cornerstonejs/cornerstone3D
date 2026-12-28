import {
  BrushTool,
  Enums,
  LabelmapBaseTool,
  LengthTool,
  init,
  segmentation as masks,
  utilities,
  type Types,
} from '@cornerstonejs/tools';
import { createLabelmapMemo } from '@cornerstonejs/tools/utilities/segmentation/createLabelmapMemo';
import { MaskDelta } from '@cornerstonejs/tools/utilities/segmentation/maskDelta';
import { OwnStrategyCallbacks } from './own';
import getStatistics from '@cornerstonejs/tools/utilities/segmentation/getStatistics';

const { LabelmapMemo } = utilities.segmentation;
const { StrategyCallbacks } = Enums;

export async function model(viewport, run, options: Types.SegmentMaskOptions) {
  await masks.editSegmentMask({ segmentationId: 'organs', segmentIndex: 1 }, run, { viewport, preview: true });
  const edit = masks.editSegmentMask;
  return [edit, options, createLabelmapMemo, MaskDelta, getStatistics];
}

export function memo(voxels) {
  const own = LabelmapMemo.createLabelmapMemo('organs', voxels);
  return own as utilities.segmentation.LabelmapMemo.LabelmapMemo;
}

export const fill = {
  [StrategyCallbacks.Fill]: (operationData) => {
    const { segmentsLocked, segmentIndex, memo: strokeMemo } = operationData;
    if (segmentsLocked.includes(segmentIndex)) return;
    operationData.createMemo('organs', operationData.segmentationVoxelManager);
    strokeMemo.voxelManager.setAtIndex(0, segmentIndex);
  },
  [StrategyCallbacks.INTERNAL_setValue]({ overwriteSegmentIndices = [] }, { index }) {
    return overwriteSegmentIndices.length + index;
  },
  [StrategyCallbacks.Initialize]: (operationData) => operationData.viewport,
};

// Callbacks of the application.
export const own = { [OwnStrategyCallbacks.Fill]: (data) => data.segmentsLocked };

export class OwnBrush extends BrushTool {
  save() {
    return this.editor.createMemo('organs');
  }
  paint = (voxels) => {
    if (this.hasPreviewData()) this.acceptPreview();
    return this.createMemo('organs', voxels);
  };
}

export class OwnBase extends LabelmapBaseTool {
  createMemo(segmentationId, voxels) {
    return super.createMemo(segmentationId, voxels);
  }
}

export class OwnLength extends LengthTool {
  change(element, record) {
    return this.createMemo(element, record);
  }
}

export class Editor {
  createMemo() {
    return this.createMemo();
  }
}

// An object of the application with the same fields.
export const row = (segmentsLocked) => ({ segmentsLocked, fill: (data) => data.segmentsLocked });

init({ segmentation: { overwriteMode: 'visible' } });
init({ segmentation: { overwriteMode: row ? 'none' : 'all' } });
init({ addons: {} } as Parameters<typeof init>[0]);
