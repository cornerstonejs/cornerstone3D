import {
  addTool,
  AngleTool,
  annotation,
  ArrowAnnotateTool,
  BidirectionalTool,
  CircleROITool,
  CobbAngleTool,
  EllipticalROITool,
  HeightTool,
  LengthTool,
  LivewireContourTool,
  PlanarFreehandROITool,
  RectangleROITool,
  SplineROITool,
  ToolGroupManager,
  UltrasoundDirectionalTool,
  utilities,
} from '../src';
import { openBrushScene } from './brushScene';
import { drawn, pass, passUntil, startVirtualTime } from './virtualTime';

/** Points on the 16 x 16 image with pixels of 1 mm. */
export const shapes = new Map([
  [AngleTool, '3,3 6,6 9,3'],
  [ArrowAnnotateTool, '3,5 9,5'],
  [BidirectionalTool, '3,6 9,6 6,5 6,7'],
  [CircleROITool, '6,6 6,3 6,9 3,6 9,6'],
  [CobbAngleTool, '3,3 9,3 3,7 9,8'],
  [EllipticalROITool, '6,3 6,9 4,6 8,6'],
  [HeightTool, '5,3 5,9'],
  [LengthTool, '3,5 9,5'],
  [LivewireContourTool, '3,3 9,3 9,9 3,9'],
  [PlanarFreehandROITool, '3,3 9,3 9,9 3,9'],
  [RectangleROITool, '3,3 9,3 3,9 9,9'],
  [SplineROITool, '3,3 9,3 9,9 3,9'],
  [UltrasoundDirectionalTool, '3,5 9,5'],
]);

/** One measurement with its text at [1, 13], drawn and with its statistics. */
export async function openTextBoxScene(Tool, configuration = {}) {
  const { toolName } = Tool;
  addTool(Tool);
  await startVirtualTime();
  const scene = await passUntil(openBrushScene());
  const box = { x: 0, y: 0, width: 50, height: 20 };
  window.SVGElement.prototype.getBBox = () => box;
  const { viewport } = scene;
  const group = ToolGroupManager.getToolGroup(scene.key);
  group.addTool(toolName, {
    calculateStats: true,
    getTextCallback: (done) => done('text'),
    ...configuration,
  });
  group.setToolPassive(toolName);
  const points = shapes
    .get(Tool)
    .split(' ')
    .map((point) => [...point.split(',').map(Number), 0]);
  const isContour = [
    LivewireContourTool,
    PlanarFreehandROITool,
    SplineROITool,
  ].includes(Tool);
  const isSpline = Tool === SplineROITool;
  const record = {
    annotationUID: `text-of-${toolName}`,
    highlighted: false,
    isVisible: true,
    invalidated: true,
    metadata: { toolName, ...viewport.getViewReference() },
    data: {
      label: 'the text',
      cachedStats: {},
      ...(isContour && { contour: { closed: true, polyline: points } }),
      ...(isSpline && { spline: { type: 'LINEAR' } }),
      handles: {
        points: isContour && !isSpline ? [] : points,
        activeHandleIndex: null,
        textBox: { hasMoved: true, worldPosition: [1, 13, 0] },
      },
    },
  };
  annotation.state.addAnnotation(record, { viewport });
  const render = async () => {
    utilities.triggerAnnotationRender([viewport]);
    await drawn();
  };
  await render();
  // The first statistics of some tools are throttled
  await pass(150);
  record.invalidated = false;

  return {
    viewport,
    element: viewport.element,
    tool: group.getToolInstance(toolName),
    record,
    render,
    close() {
      annotation.state.removeAllAnnotations();
      scene.close();
    },
  };
}
