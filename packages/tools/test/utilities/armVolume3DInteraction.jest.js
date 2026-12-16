import * as cornerstone from '@cornerstonejs/core';
import { Events } from '../../src/enums';
import mouseDownListener from '../../src/eventListeners/mouse/mouseDownListener';
import armVolume3DInteraction from '../../src/utilities/armVolume3DInteraction';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

const mouse = (type, clientX) =>
  new MouseEvent(type, { bubbles: true, buttons: 1, clientX, clientY: 10 });

describe('armVolume3DInteraction', () => {
  let element;
  let viewport;
  let sampleDistance;

  beforeEach(() => {
    jest.useFakeTimers();
    sampleDistance = 1;
    const mapper = {
      getSampleDistance: () => sampleDistance,
      setSampleDistance: (distance) => {
        sampleDistance = distance;
      },
    };
    viewport = {
      type: cornerstone.Enums.ViewportType.VOLUME_3D,
      sWidth: 1000,
      sHeight: 1000,
      getActors: () => [{ actor: { getMapper: () => mapper } }],
      canvasToWorld: ([x, y]) => [x, y, 0],
      render: jest.fn(),
    };
    cornerstone.getEnabledElement.mockReturnValue({ viewport });

    element = document.createElement('div');
    document.body.appendChild(element);
    element.addEventListener('mousedown', mouseDownListener);
    element.addEventListener(Events.MOUSE_DOWN, () =>
      armVolume3DInteraction(element)
    );
  });

  afterEach(() => {
    element.remove();
    jest.useRealTimers();
  });

  it('lowers the quality during a drag and restores it on release', () => {
    element.dispatchEvent(mouse('mousedown', 10));
    document.dispatchEvent(mouse('mousemove', 40));
    expect(sampleDistance).toBeGreaterThan(1);

    document.dispatchEvent(mouse('mouseup', 40));
    expect(sampleDistance).toBe(1);
    expect(viewport.render).toHaveBeenCalledTimes(1);
  });

  it('restores the quality after a quick click, whose MOUSE_DOWN comes after the native mouseup', () => {
    element.dispatchEvent(mouse('mousedown', 10));
    document.dispatchEvent(mouse('mouseup', 10));
    jest.runAllTimers();

    expect(sampleDistance).toBe(1);
    // The render proves that the click armed the interaction and then ended it.
    expect(viewport.render).toHaveBeenCalledTimes(1);
  });
});
