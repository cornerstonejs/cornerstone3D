import { getEnabledElement } from '@cornerstonejs/core';
import PlanarRotateTool from '../src/tools/PlanarRotateTool';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));
jest.mock('../src/utilities/getViewportICamera', () => ({
  __esModule: true,
  default: () => ({ viewPlaneNormal: [0, 0, 1], viewUp: [0, -1, 0] }),
}));

describe('PlanarRotateTool on a drag along a line through the center', () => {
  const element = document.createElement('div');

  function drag(start, current) {
    getEnabledElement.mockReturnValue({
      viewport: { canvasToWorld: () => [0, 0, 0] },
    });
    const tool = new PlanarRotateTool();
    tool.setAngle = jest.fn();
    tool._dragCallback({
      detail: {
        element,
        startPoints: { world: start },
        currentPoints: { world: current },
      },
    });
    return tool.setAngle.mock.calls.map(([, angle]) => angle);
  }

  // The cosine of these vectors rounds to just past 1 and -1.
  it('does not turn the image when the pointer stays on its side', () => {
    const [angle] = drag([1, 6, 0], [1, 6, 0]);
    expect(angle).toBeCloseTo(0, 5);
  });

  it('turns the image by half a turn when the pointer crosses the center', () => {
    const [angle] = drag([1, 6, 0], [-1, -6, 0]);
    expect(Math.abs(angle)).toBeCloseTo(180, 10);
  });

  it('skips a drag that starts in the center', () => {
    expect(drag([0, 0, 0], [1, 6, 0])).toEqual([]);
  });
});
