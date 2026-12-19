import type { Types as CoreTypes } from '@cornerstonejs/core';
import {
  addTool,
  removeTool,
  ProbeTool,
  utilities,
} from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/tools';
import { MarkerExcludeTool, MarkerIncludeTool } from './PromptTools';

const { filterAnnotationsWithinSlice } = utilities.planar;

/** One point placed on an axial slice by the tool of a name. */
function onePoint(toolName: string): Types.Annotation {
  return {
    annotationUID: toolName,
    isVisible: true,
    metadata: {
      toolName,
      FrameOfReferenceUID: 'frame',
      viewPlaneNormal: [0, 0, 1],
    },
    data: { handles: { points: [[5.3, 7.2, 3.4]] } },
  } as Types.Annotation;
}

/**
 * The include and exclude markers are built on the Probe, which shows in any
 * orientation. They are prompts for the slice where they were placed, so they
 * stay in its plane: on a turned slice through them they are no prompts.
 */
describe('the include and exclude markers', () => {
  const tools = [ProbeTool, MarkerIncludeTool, MarkerExcludeTool];
  const annotations = ['Probe', 'MarkerInclude', 'MarkerExclude'].map(onePoint);
  const kept = (camera: Partial<CoreTypes.ICamera>) =>
    filterAnnotationsWithinSlice(
      annotations,
      camera as CoreTypes.ICamera,
      1
    ).map(({ annotationUID }) => annotationUID);

  beforeAll(() => tools.forEach(addTool));
  afterAll(() => tools.forEach(removeTool));

  it('show on the slice of their plane through their point', () => {
    expect(kept({ focalPoint: [0, 0, 3], viewPlaneNormal: [0, 0, 1] })).toEqual(
      ['Probe', 'MarkerInclude', 'MarkerExclude']
    );
  });

  it('do not show on a sagittal or coronal slice through their point, where a Probe does', () => {
    expect(kept({ focalPoint: [5, 0, 0], viewPlaneNormal: [1, 0, 0] })).toEqual(
      ['Probe']
    );
    expect(kept({ focalPoint: [0, 7, 0], viewPlaneNormal: [0, 1, 0] })).toEqual(
      ['Probe']
    );
  });
});
