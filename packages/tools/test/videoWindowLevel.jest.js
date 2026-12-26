jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

import { getEnabledElement } from '@cornerstonejs/core';
import WindowLevelTool from '../src/tools/WindowLevelTool';

it('adjusts the decoded video window without reading pixels on each drag', () => {
  const element = document.createElement('div');
  const appearance = {};
  const viewport = {
    getCurrentMode: () => 'video',
    getSourceDisplaySetId: () => 'movie',
    getImageData: jest.fn(),
    getEffectiveDisplaySetAppearance: () => appearance,
    setDisplaySetAppearance: (id, value) => {
      expect(id).toBe('movie');
      Object.assign(appearance, value);
    },
    render: jest.fn(),
  };
  getEnabledElement.mockReturnValue({ viewport });
  const tool = new WindowLevelTool();
  const drag = { detail: { element, deltaPoints: { canvas: [0, 40] } } };
  tool.mouseDragCallback(drag);
  expect(appearance.voiRange).toEqual({ lower: 10, upper: 265 });
  tool.mouseDragCallback(drag);
  expect(appearance.voiRange).toEqual({ lower: 20, upper: 275 });
  expect(viewport.getImageData).not.toHaveBeenCalled();
});
