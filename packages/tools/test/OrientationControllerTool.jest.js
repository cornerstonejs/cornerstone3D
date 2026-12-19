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

/** The spy stops the real setup of the controller after the first step. */
function mockOrientableViewport() {
  addActors.mockImplementation(() => {
    throw new Error('controller added');
  });
  core.getEnabledElementByIds.mockReturnValue({
    viewport: {
      element: document.createElement('div'),
      type: core.Enums.ViewportType.VOLUME_3D,
    },
  });
}

it('skips a viewport without orientation support', () => {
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

it('adds no controller when the tool is disabled before the delay ends', () => {
  mockOrientableViewport();
  toolGroup.addViewport('first', 're');

  toolGroup.setToolEnabled(toolName);
  toolGroup.addViewport('second', 're');
  toolGroup.setToolDisabled(toolName);
  expect(() => jest.runAllTimers()).not.toThrow();

  toolGroup.setToolEnabled(toolName);
  expect(() => jest.runAllTimers()).toThrow('controller added');
});

it('adds no controller for a viewport that leaves the tool group before the delay ends', () => {
  mockOrientableViewport();
  toolGroup.setToolEnabled(toolName);
  toolGroup.addViewport('vp', 're');
  toolGroup.removeViewports('re', 'vp');

  expect(() => jest.runAllTimers()).not.toThrow();
});

it('adds the controller only from the tool of the current tool group', () => {
  mockOrientableViewport();
  toolGroup.setToolEnabled(toolName);
  ToolGroupManager.destroyToolGroup('tg');
  toolGroup = ToolGroupManager.createToolGroup('tg');
  toolGroup.addTool(toolName);
  toolGroup.setToolEnabled(toolName);
  toolGroup.addViewport('vp', 're');

  expect(() => jest.runAllTimers()).toThrow('controller added');
  expect(addActors.mock.contexts[0]).toBe(
    toolGroup.getToolInstance(toolName).widget
  );
});

it('reports the controller of a viewport after the add delay', () => {
  mockOrientableViewport();
  addActors.mockImplementation(function (viewportId) {
    this.actors.set(viewportId, []);
    throw new Error('controller added');
  });
  const tool = toolGroup.getToolInstance(toolName);
  toolGroup.addViewport('vp', 're');
  toolGroup.setToolEnabled(toolName);

  jest.advanceTimersByTime(OrientationControllerTool.ADD_MARKER_DELAY_MS - 1);
  expect(tool.hasOrientationMarker('vp')).toBe(false);
  expect(() => jest.advanceTimersByTime(1)).toThrow('controller added');
  expect(tool.hasOrientationMarker('vp')).toBe(true);
  expect(tool.hasOrientationMarker('other')).toBe(false);
});

it('adds the controller only while a planar viewport draws with WebGL', () => {
  let draw = 'canvas';
  const changeRenderPlan = (nextDraw) => {
    draw = nextDraw;
    core.eventTarget.dispatchEvent(
      new CustomEvent(core.Enums.Events.RENDER_PLAN_CHANGED, {
        detail: { viewportId: 'vp', renderingEngineId: 're' },
      })
    );
  };
  addActors.mockImplementation(function (viewportId) {
    this.actors.set(viewportId, []);
    throw new Error('controller added');
  });
  core.getEnabledElementByIds.mockReturnValue({
    viewport: {
      element: document.createElement('div'),
      getCurrentMode: () => 'volume',
      getRenderPlan: () => [{ displaySetId: 'ct', role: 'source', draw }],
      getSourceDisplaySetId: () => 'ct',
    },
  });
  const tool = toolGroup.getToolInstance(toolName);
  toolGroup.addViewport('vp', 're');
  toolGroup.setToolEnabled(toolName);

  expect(() => jest.runAllTimers()).not.toThrow();
  expect(addActors).not.toHaveBeenCalled();

  changeRenderPlan('webgl');
  expect(() => jest.runAllTimers()).toThrow('controller added');
  expect(tool.hasOrientationMarker('vp')).toBe(true);

  changeRenderPlan('canvas');
  expect(tool.hasOrientationMarker('vp')).toBe(false);

  toolGroup.setToolDisabled(toolName);
  changeRenderPlan('webgl');
  expect(() => jest.runAllTimers()).not.toThrow();
  expect(addActors).toHaveBeenCalledTimes(1);
});
