import type { Types } from '@cornerstonejs/core';
import { getToolGroup } from '../../store/ToolGroupManager';
import triggerAnnotationRenderForViewportIds from '../triggerAnnotationRenderForViewportIds';
import { getBrushToolInstances } from './getBrushToolInstances';
import type BrushTool from '../../tools/segmentation/BrushTool';

/** Whether the active strategy of a brush tool uses the threshold. */
function usesThreshold(tool: BrushTool): boolean {
  return tool.configuration.activeStrategy.toLowerCase().includes('threshold');
}

export function setBrushThresholdForToolGroup(
  toolGroupId: string,
  threshold: {
    range: Types.Point2;
    isDynamic: boolean;
    dynamicRadius: number;
  }
) {
  const toolGroup = getToolGroup(toolGroupId);

  if (toolGroup === undefined) {
    return;
  }

  const brushBasedToolInstances = getBrushToolInstances(toolGroupId);

  brushBasedToolInstances.forEach((tool) => {
    if (!usesThreshold(tool)) {
      return;
    }

    tool.configuration = {
      ...tool.configuration,
      threshold: {
        ...tool.configuration.threshold,
        ...threshold,
      },
    };
  });

  // Trigger an annotation render for any viewports on the toolgroup
  const viewportsInfo = toolGroup.getViewportsInfo();

  if (!viewportsInfo.length) {
    return;
  }

  // Use helper to get array of viewportIds, or we just end up doing this mapping
  // ourselves here.
  const viewportIds = toolGroup.getViewportIds();

  triggerAnnotationRenderForViewportIds(viewportIds);
}

export function getBrushThresholdForToolGroup(toolGroupId: string) {
  const toolGroup = getToolGroup(toolGroupId);

  if (toolGroup === undefined) {
    return;
  }

  const toolInstances = toolGroup._toolInstances;

  if (!Object.keys(toolInstances).length) {
    return;
  }

  // setBrushThresholdForToolGroup sets the threshold only on the brushes whose
  // strategy uses one, so read it from such a brush.
  const brushToolInstance =
    getBrushToolInstances(toolGroupId).find(usesThreshold);

  if (!brushToolInstance) {
    return;
  }

  return brushToolInstance.configuration.threshold?.range;
}
