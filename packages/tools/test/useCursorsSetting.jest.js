import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { getEnabledElementByIds, Settings } from '@cornerstonejs/core';
import { MouseBindings } from '../src/enums';
import { addTool, removeTool } from '../src/store/addTool';
import * as ToolGroupManager from '../src/store/ToolGroupManager';
import PanTool from '../src/tools/PanTool';
import ZoomTool from '../src/tools/ZoomTool';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByIds: jest.fn(),
  getRenderingEngine: () => ({ renderViewport() {} }),
  getRenderingEngines: () => [{ id: 'engine' }],
}));

const toolGroupId = 'cursors';
const primary = { bindings: [{ mouseButton: MouseBindings.Primary }] };

/** The Settings page of the documentation describes these cases. */
describe('the setting useCursors', () => {
  const settings = Settings.getRuntimeSettings();
  // jsdom has none. A cursor is an SVG image behind such an address.
  const { createObjectURL } = URL;
  let element;
  let toolGroup;

  beforeEach(() => {
    URL.createObjectURL = () => 'blob:cursor';
    element = document.createElement('div');
    element.style.cursor = 'help';
    getEnabledElementByIds.mockReturnValue({ viewport: { element } });
    addTool(PanTool);
    addTool(ZoomTool);
    toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
    toolGroup.addTool(PanTool.toolName);
    toolGroup.addTool(ZoomTool.toolName);
  });

  afterEach(() => {
    URL.createObjectURL = createObjectURL;
    settings.unset('useCursors');
    ToolGroupManager.destroyToolGroup(toolGroupId);
    removeTool(PanTool);
    removeTool(ZoomTool);
  });

  it('is on, so an active tool shows its cursor', () => {
    expect(settings.get('useCursors')).toBe(true);
    toolGroup.addViewport('viewport', 'engine');
    toolGroup.setToolActive(PanTool.toolName, primary);

    expect(element.style.cursor).not.toBe('help');
  });

  it('keeps the cursor of the element when it is off before', () => {
    settings.set('useCursors', false);
    toolGroup.addViewport('viewport', 'engine');
    toolGroup.setToolActive(PanTool.toolName, primary);

    expect(element.style.cursor).toBe('help');
  });

  it('is read at the next activation and removes no cursor by itself', () => {
    toolGroup.addViewport('viewport', 'engine');
    toolGroup.setToolActive(PanTool.toolName, primary);
    const shown = element.style.cursor;

    settings.set('useCursors', false);
    expect(element.style.cursor).toBe(shown);
    toolGroup.setToolPassive(PanTool.toolName);
    toolGroup.setToolActive(ZoomTool.toolName, primary);
    expect(element.style.cursor).toBe(shown);

    settings.unset('useCursors');
    toolGroup.setToolActive(ZoomTool.toolName, primary);
    expect(element.style.cursor).not.toBe(shown);
  });
});
