jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElement: jest.fn(),
}));

import { afterEach, beforeEach, expect, it } from '@jest/globals';
import { getEnabledElement } from '@cornerstonejs/core';
import WSIViewport from '../../core/src/RenderingEngine/Viewports/WSI/WSIViewport';
import { mountNext, unmount } from '../../core/test/utils/wsiStandIn';
import WindowLevelTool from '../src/tools/WindowLevelTool';

/**
 * The window level tool on a slide. In the 6.0 betas each move of the mouse
 * threw "Viewport is not a valid type": a slide has no window until one is set.
 */

let slide;

beforeEach(async () => {
  slide = await mountNext(WSIViewport);
  getEnabledElement.mockReturnValue({ viewport: slide.viewport });
});

afterEach(() => unmount(slide));

const drag = (canvas) =>
  new WindowLevelTool().mouseDragCallback({
    detail: { element: slide.element, deltaPoints: { canvas } },
  });

it('moves the window of a slide from the full range on, as that of a video', () => {
  const window = () => slide.viewport.getDisplaySetAppearance().voiRange;

  expect(window()).toBeUndefined();
  drag([0, 40]);
  expect(window()).toEqual({ lower: 10, upper: 265 });
  drag([-80, 0]);
  expect(window()).toEqual({ lower: 20, upper: 255 });
});

it('leaves an empty viewport as it is, with an error', () => {
  slide.viewport.removeDisplaySet(
    slide.viewport.getDisplaySets()[0].displaySetId
  );

  expect(() => drag([0, 40])).toThrow('Viewport is not a valid type');
});
