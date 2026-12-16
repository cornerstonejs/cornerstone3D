import * as core from '@cornerstonejs/core';
import { addTool, removeTool } from '../src/store';
import * as ToolGroupManager from '../src/store/ToolGroupManager';
import OrientationControllerTool from '../src/tools/OrientationControllerTool';
import { vtkOrientationControllerWidget } from '../src/utilities/vtkjs/OrientationControllerWidget';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByIds: jest.fn(),
  getRenderingEngine: () => ({ renderViewport: () => {} }),
  getRenderingEngines: () => [{ id: 're' }],
}));

const { toolName } = OrientationControllerTool;
let toolGroup;
let addActors;

beforeEach(() => {
  jest.useFakeTimers();
  addActors = jest
    .spyOn(vtkOrientationControllerWidget.prototype, 'addActorsToViewport')
    .mockImplementation(() => {});
  addTool(OrientationControllerTool);
  toolGroup = ToolGroupManager.createToolGroup('tg');
  toolGroup.addTool(toolName);
});

afterEach(() => {
  ToolGroupManager.destroyToolGroup('tg');
  removeTool(OrientationControllerTool);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('skips a viewport that has no isOrientationChangeable', () => {
  core.getEnabledElementByIds.mockReturnValue({
    viewport: { element: document.createElement('div') },
  });

  expect(() => {
    toolGroup.addViewport('first', 're');
    toolGroup.setToolEnabled(toolName);
    toolGroup.addViewport('second', 're');
    jest.runAllTimers();
    toolGroup.removeViewports('re', 'second');
    toolGroup.setToolDisabled(toolName);
  }).not.toThrow();
  expect(addActors).not.toHaveBeenCalled();
});
