import { describe, it, expect, afterEach } from '@jest/globals';
import {
  addTool,
  removeTool,
  ToolGroupManager,
  VolumeCroppingTool,
} from '../src';

const { toolName } = VolumeCroppingTool;

describe('arrays in the configuration of addTool', () => {
  afterEach(() => {
    ToolGroupManager.destroyToolGroup('configured-arrays');
    removeTool(VolumeCroppingTool);
  });

  it('uses a sphere color whose values are all in the default color', () => {
    addTool(VolumeCroppingTool);
    const toolGroup = ToolGroupManager.createToolGroup('configured-arrays');

    toolGroup.addTool(toolName, { sphereColors: { AXIAL: [0, 0, 1] } });

    expect(toolGroup.getToolConfiguration(toolName).sphereColors).toEqual({
      SAGITTAL: [1, 1, 0],
      CORONAL: [0, 1, 0],
      AXIAL: [0, 0, 1],
      CORNERS: [0, 0, 1],
    });
  });
});
