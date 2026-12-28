import { describe, it, expect, afterEach, jest } from '@jest/globals';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import { takeViewerGestures } from '../src/utilities/viewerGestureBridge';
import { mountNext, unmount } from './utils/wsiStandIn';

/**
 * The microscopy viewer has a wheel, a pinch and a box zoom of its own. A
 * gesture that something else takes, as a tool that is bound to it, does not
 * reach them. The real map is asked in
 * `tests/vitest-browser/slideGestures.browser.test.ts`.
 */

let made;
let stop;

afterEach(() => {
  stop?.();
  unmount(made);
});

const wheel = () => ({ originalEvent: new WheelEvent('wheel') });
const press = (pointerType, pointers) => ({
  originalEvent: Object.assign(new Event('pointerdown'), { pointerType }),
  activePointers: Array(pointers).fill({}),
});

describe('A gesture on a slide', () => {
  it('reaches the interactions of the map unless something else takes it', async () => {
    made = await mountNext(WSIViewport);

    const { map } = made;

    expect(map.dispatch('wheel', wheel())).toBe(true);

    stop = takeViewerGestures(({ event }) => event.type === 'wheel');

    expect(map.dispatch('wheel', wheel())).toBe(false);
    expect(map.dispatch('pointerdown', press('mouse', 1))).toBe(true);

    stop();

    expect(map.dispatch('wheel', wheel())).toBe(true);
  });

  it('comes with its viewport and the number of fingers', async () => {
    made = await mountNext(WSIViewport);

    const { viewport, element, map } = made;
    const taker = jest.fn(() => false);

    stop = takeViewerGestures(taker);
    map.dispatch('pointerdown', press('touch', 2));
    map.dispatch('pointerdown', press('mouse', 1));

    expect(taker.mock.calls.map(([gesture]) => gesture)).toEqual([
      expect.objectContaining({
        element,
        viewportId: viewport.id,
        renderingEngineId: viewport.renderingEngineId,
        touches: 2,
      }),
      expect.objectContaining({ touches: undefined }),
    ]);

    viewport.destroy();
    map.dispatch('wheel', wheel());

    expect(taker).toHaveBeenCalledTimes(2);
  });
});
