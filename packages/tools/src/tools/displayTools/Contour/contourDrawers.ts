import type { Types } from '@cornerstonejs/core';
import { SegmentationRepresentations, ToolModes } from '../../../enums';
import { state } from '../../../store/state';
import { mountOf } from '../../../display/mounted';
import type { BaseTool, AnnotationDisplayTool } from '../../base';
import type { IToolClassReference } from '../../../types';

/**
 * The contours of a segmentation draw in every viewport that shows them, as
 * a labelmap or a surface does, whatever the viewport's tool group holds. A
 * tool of the group in a mode that draws keeps drawing its contours, with its
 * hover and edit states. Any other contour tool draws through one instance
 * kept here. That instance belongs to no tool group, so it gets no input, and
 * it draws only the contours of segmentations. Either way the look of a
 * contour comes from the display styles of its segmentation.
 */
const drawers = new Map<
  string,
  {
    Tool: IToolClassReference;
    drawer?: AnnotationDisplayTool;
    defaults?: Record<string, unknown>;
  }
>();

function createDrawer(Tool: IToolClassReference, toolName: string) {
  const prototype = Tool.prototype as {
    isContourSegmentationTool?: () => boolean;
    renderAnnotation?: unknown;
  };
  if (
    typeof prototype.isContourSegmentationTool !== 'function' ||
    typeof prototype.renderAnnotation !== 'function'
  )
    return;
  const drawer = new Tool({ name: toolName }) as AnnotationDisplayTool;
  // A freehand, spline or livewire ROI shares the class family of the
  // contour segmentation tools, but it measures: it draws only in a group.
  if (
    !(
      drawer as unknown as { isContourSegmentationTool(): boolean }
    ).isContourSegmentationTool()
  )
    return;
  drawer.mode = ToolModes.Enabled;
  const filter = drawer.filterInteractableAnnotationsForElement.bind(drawer);
  drawer.filterInteractableAnnotationsForElement = (element, annotations) =>
    filter(
      element,
      annotations.filter((annotation) => annotation.data?.segmentation)
    );
  return drawer;
}

function drawerFor(toolName: string) {
  const Tool = state.tools[toolName]?.toolClass;
  if (!Tool) return;
  let entry = drawers.get(toolName);
  if (entry?.Tool !== Tool) {
    const drawer = createDrawer(Tool, toolName);
    entry = { Tool, drawer, defaults: drawer?.configuration };
    drawers.set(toolName, entry);
  }
  if (!entry.drawer) return;
  // Draw with the configuration that the application gave the tool, so that
  // a contour has the same outline in every viewport. A spline drawn with
  // another resolution would be recomputed by each viewport in turn.
  const owner = state.toolGroups.find((group) => group.hasTool(toolName));
  entry.drawer.configuration =
    owner?.getToolInstance(toolName).configuration ?? entry.defaults;
  return entry.drawer;
}

/** Imported contours and cuts use this tool, which the segmentation render
 * registers itself when a viewport shows contours. */
const freehandContourToolName = 'PlanarFreehandContourSegmentationTool';

/**
 * Whether a contour of a segmentation stored under this tool name can be
 * drawn. As in 5.x, its tool class must be registered with `addTool`, as for
 * a spline or livewire contour. The freehand contour tool always can.
 *
 * @param toolName - The `metadata.toolName` of the contour.
 */
export function isContourToolRegistered(toolName: string): boolean {
  return (
    toolName === freehandContourToolName || !!state.tools[toolName]?.toolClass
  );
}

/**
 * The drawers of the contour tools that the tool group of a viewport does not
 * draw with, so that its annotation render draws each contour once.
 *
 * @param viewport - The viewport of the annotation render.
 * @param groupTools - The tools of its tool group in a mode that draws.
 */
export function segmentationContourDrawers(
  viewport: Types.IViewport,
  groupTools: BaseTool[]
): AnnotationDisplayTool[] {
  if (
    !mountOf(viewport)?.current.some(
      (item) => item.type === SegmentationRepresentations.Contour
    )
  )
    return [];
  const drawn = new Set(groupTools.map((tool) => tool.getToolName()));
  const result: AnnotationDisplayTool[] = [];
  for (const toolName of Object.keys(state.tools)) {
    if (drawn.has(toolName)) continue;
    const drawer = drawerFor(toolName);
    if (drawer) result.push(drawer);
  }
  return result;
}
