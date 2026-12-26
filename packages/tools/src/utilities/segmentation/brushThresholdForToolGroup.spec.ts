import { addTool, removeTool } from '../../store/addTool';
import * as ToolGroupManager from '../../store/ToolGroupManager';
import BrushTool from '../../tools/segmentation/BrushTool';
import {
  getBrushThresholdForToolGroup,
  setBrushThresholdForToolGroup,
} from './brushThresholdForToolGroup';

const toolGroupId = 'brushThresholdForToolGroup';
const threshold = {
  range: [-150, 250] as [number, number],
  isDynamic: false,
  dynamicRadius: 0,
};

/** The usual set of brush instances: a plain brush comes first. */
function createToolGroup(withThresholdBrush = true) {
  const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
  toolGroup.addToolInstance('CircularBrush', BrushTool.toolName, {
    activeStrategy: 'FILL_INSIDE_CIRCLE',
  });
  toolGroup.addToolInstance('CircularEraser', BrushTool.toolName, {
    activeStrategy: 'ERASE_INSIDE_CIRCLE',
  });
  if (withThresholdBrush) {
    toolGroup.addToolInstance('ThresholdCircle', BrushTool.toolName, {
      activeStrategy: 'THRESHOLD_INSIDE_CIRCLE',
    });
  }
  return toolGroup;
}

describe('getBrushThresholdForToolGroup', () => {
  beforeAll(() => {
    addTool(BrushTool);
  });

  afterAll(() => {
    removeTool(BrushTool);
  });

  afterEach(() => {
    ToolGroupManager.destroyToolGroup(toolGroupId);
  });

  it('returns the range that setBrushThresholdForToolGroup set when a plain brush is added first', () => {
    createToolGroup();

    setBrushThresholdForToolGroup(toolGroupId, threshold);

    expect(getBrushThresholdForToolGroup(toolGroupId)).toEqual([-150, 250]);
  });

  it('returns the configured range of the threshold brush before any set call', () => {
    const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
    toolGroup.addToolInstance('CircularBrush', BrushTool.toolName, {
      activeStrategy: 'FILL_INSIDE_CIRCLE',
    });
    toolGroup.addToolInstance('ThresholdCircle', BrushTool.toolName, {
      activeStrategy: 'THRESHOLD_INSIDE_CIRCLE',
      threshold: { range: [10, 20], isDynamic: false, dynamicRadius: 0 },
    });

    expect(getBrushThresholdForToolGroup(toolGroupId)).toEqual([10, 20]);
  });

  it('returns undefined when no brush uses a threshold strategy', () => {
    createToolGroup(false);

    expect(getBrushThresholdForToolGroup(toolGroupId)).toBeUndefined();
  });

  it('returns undefined for a threshold brush without a threshold configuration', () => {
    createToolGroup();

    expect(getBrushThresholdForToolGroup(toolGroupId)).toBeUndefined();
  });

  it('returns the range when the threshold brush is the first brush', () => {
    const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
    toolGroup.addToolInstance('ThresholdCircle', BrushTool.toolName, {
      activeStrategy: 'THRESHOLD_INSIDE_CIRCLE',
    });
    toolGroup.addToolInstance('CircularBrush', BrushTool.toolName, {
      activeStrategy: 'FILL_INSIDE_CIRCLE',
    });

    setBrushThresholdForToolGroup(toolGroupId, threshold);

    expect(getBrushThresholdForToolGroup(toolGroupId)).toEqual([-150, 250]);
  });

  it('returns undefined for an unknown tool group or one without tools', () => {
    expect(getBrushThresholdForToolGroup('missing')).toBeUndefined();

    ToolGroupManager.createToolGroup(toolGroupId);
    expect(getBrushThresholdForToolGroup(toolGroupId)).toBeUndefined();
  });
});
