import {
  addTool,
  annotation,
  Enums,
  ToolGroupManager,
  UltrasoundDirectionalTool,
} from '../src';
import { openBrushScene } from './brushScene';

const { MOUSE_DRAG, MOUSE_UP } = Enums.Events;

it('moves the text of UltrasoundDirectionalTool and not its line', async () => {
  const { toolName } = UltrasoundDirectionalTool;
  addTool(UltrasoundDirectionalTool);
  const scene = await openBrushScene();
  const { element } = scene.viewport;
  const group = ToolGroupManager.getToolGroup(scene.key);
  group.addTool(toolName);
  group.setToolPassive(toolName);
  const points = [
    [3, 5, 0],
    [9, 5, 0],
  ];
  const textBox = { hasMoved: true, worldPosition: [1, 13, 0] };
  const record = {
    annotationUID: 'directional',
    metadata: { toolName, ...scene.viewport.getViewReference() },
    data: {
      cachedStats: {},
      handles: { points: structuredClone(points), textBox },
    },
  };
  annotation.state.addAnnotation(record, { viewport: scene.viewport });

  const deltaPoints = { world: [2, -4, 0] };
  const event = { detail: { element, deltaPoints }, preventDefault() {} };
  group
    .getToolInstance(toolName)
    .handleSelectedCallback(event, record, textBox);
  element.dispatchEvent(new CustomEvent(MOUSE_DRAG, event));
  element.dispatchEvent(new CustomEvent(MOUSE_UP, event));

  expect(textBox.worldPosition).toEqual([3, 9, 0]);
  expect(record.data.handles.points).toEqual(points);
  annotation.state.removeAllAnnotations();
  scene.close();
});
