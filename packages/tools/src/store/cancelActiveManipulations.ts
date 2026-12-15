import { getEnabledElement } from '@cornerstonejs/core';
import { cancelDrawing, isDrawing } from '../display/drawing';
import { annotationEntry } from '../stateManagement/records';
import { ToolModes } from '../enums';
import getToolsWithModesForElement from '../utilities/getToolsWithModesForElement';
import filterToolsWithAnnotationsForElement from './filterToolsWithAnnotationsForElement';

/** Stop the current gesture. For simple measurements the default preserves
 * the last geometry, as in 5.x. Use display.forViewport(viewport).cancel()
 * for Escape or pass keepAnnotation: false to discard a drawing. */
export default function cancelActiveManipulations(
  element: HTMLDivElement,
  {
    keepAnnotation = true,
    collectionId,
  }: { keepAnnotation?: boolean; collectionId?: string } = {}
): string | undefined {
  const viewport = getEnabledElement(element)?.viewport;
  if (viewport) {
    const id = cancelDrawing(viewport, collectionId, keepAnnotation);
    if (id) return id;
  }
  const tools = getToolsWithModesForElement(element, [
    ToolModes.Active,
    ToolModes.Passive,
  ]);

  const toolsWithData = filterToolsWithAnnotationsForElement(element, tools);
  for (const { tool } of toolsWithData) {
    if (isDrawing(tool.editData?.annotation)) continue;
    if (
      collectionId &&
      annotationEntry(tool.editData?.annotation?.annotationUID)
        ?.collectionId !== collectionId
    ) {
      continue;
    }
    const annotationUID = tool.cancel?.(element);
    if (annotationUID) {
      tool.doneEditMemo?.();
      return annotationUID;
    }
  }
}
