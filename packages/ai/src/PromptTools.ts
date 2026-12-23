import { getEnabledElement } from '@cornerstonejs/core';
import {
  ProbeTool,
  RectangleROITool,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import { ofThisPhase } from './utils/ofThisPhase';

/** Prompts belong to one viewport and its pending mask. */
export class MarkerIncludeTool extends ProbeTool {
  static toolName = 'MarkerInclude';
  static annotationKind = 'toolState' as const;
  static viewportLocal = true;

  filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: ToolTypes.Annotations
  ) {
    return shownIn(
      element,
      super.filterInteractableAnnotationsForElement(element, annotations)
    );
  }
}
export class MarkerExcludeTool extends MarkerIncludeTool {
  static toolName = 'MarkerExclude';
}
export class BoxPromptTool extends RectangleROITool {
  static toolName = 'BoxPrompt';
  static annotationKind = 'toolState' as const;
  static viewportLocal = true;

  filterInteractableAnnotationsForElement(
    element: HTMLDivElement,
    annotations: ToolTypes.Annotations
  ) {
    return shownIn(
      element,
      super.filterInteractableAnnotationsForElement(element, annotations)
    );
  }
}

function shownIn(
  element: HTMLDivElement,
  annotations?: ToolTypes.Annotations | null
) {
  const viewport = getEnabledElement(element)?.viewport;
  return viewport && annotations
    ? ofThisPhase(viewport, annotations)
    : annotations;
}
