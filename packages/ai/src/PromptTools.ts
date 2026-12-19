import { ProbeTool, RectangleROITool } from '@cornerstonejs/tools';

/** Prompts belong to one viewport and its pending mask. */
export class MarkerIncludeTool extends ProbeTool {
  static toolName = 'MarkerInclude';
  static annotationKind = 'toolState' as const;
  static viewportLocal = true;
}
export class MarkerExcludeTool extends MarkerIncludeTool {
  static toolName = 'MarkerExclude';
}
export class BoxPromptTool extends RectangleROITool {
  static toolName = 'BoxPrompt';
  static annotationKind = 'toolState' as const;
  static viewportLocal = true;
}
