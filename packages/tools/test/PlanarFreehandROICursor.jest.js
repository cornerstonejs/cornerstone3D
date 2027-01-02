import * as core from '@cornerstonejs/core';
import { CursorNames, setCursorForElement } from '../src/cursors';
import { addTool, removeTool } from '../src/store';
import * as ToolGroupManager from '../src/store/ToolGroupManager';
import PlanarFreehandROITool from '../src/tools/annotation/PlanarFreehandROITool';
import { MouseBindings } from '../src/enums';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByIds: jest.fn(),
  getRenderingEngine: () => ({ renderViewport: () => {} }),
  getRenderingEngines: () => [{ id: 're' }],
}));

const { toolName } = PlanarFreehandROITool;
const { createObjectURL } = URL;
let element;

beforeEach(() => {
  URL.createObjectURL = () => 'blob:cursor';
  element = document.createElement('div');
  core.getEnabledElementByIds.mockReturnValue({ viewport: { element } });
  addTool(PlanarFreehandROITool);
});

afterEach(() => {
  ToolGroupManager.destroyToolGroup('tg');
  removeTool(PlanarFreehandROITool);
  URL.createObjectURL = createObjectURL;
});

it('shows the freehand cursor when PlanarFreehandROI is active', () => {
  const toolGroup = ToolGroupManager.createToolGroup('tg');
  toolGroup.addTool(toolName);
  toolGroup.addViewport('vp', 're');

  toolGroup.setToolActive(toolName, {
    bindings: [{ mouseButton: MouseBindings.Primary }],
  });

  expect(element.style.cursor).toContain(`#${toolName}-pointer`);
});

it('keeps the FreehandROI cursor name', () => {
  setCursorForElement(element, 'FreehandROI');

  expect(element.style.cursor).toContain('#FreehandROI-pointer');
  expect(CursorNames).toContain('FreehandROI');
});
