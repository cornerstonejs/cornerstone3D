import triggerAnnotationRender from './triggerAnnotationRender';
import { getToolGroup } from '../store/ToolGroupManager';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'utilities.triggerAnnotationRenderForToolGroupIds'
);

/**
 * Triggers annotation rendering for the specified tool group IDs.
 *
 * @param toolGroupIds - An array of tool group IDs.
 */
export function triggerAnnotationRenderForToolGroupIds(
  toolGroupIds: string[]
): void {
  toolGroupIds.forEach((toolGroupId) => {
    const toolGroup = getToolGroup(toolGroupId);

    if (!toolGroup) {
      cs3dLogger.warn(`ToolGroup not available for ${toolGroupId}`);
      return;
    }

    triggerAnnotationRender(toolGroup.getViewportsInfo());
  });
}

export default triggerAnnotationRenderForToolGroupIds;
