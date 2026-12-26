import { describe, it, expect, afterEach } from '@jest/globals';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import { HEIGHT, WIDTH, mountNext, unmount } from './utils/wsiStandIn';

/**
 * A zoom into a slide ends where one pixel of the slide is 32 CSS pixels wide
 * on the screen, however the zoom is asked for. The point that the zoom is
 * about stays in its place there, and so does the zoom through a pan.
 * `tests/vitest-browser/slideZoomLimit.browser.test.ts` has the gestures of
 * the microscopy viewer.
 */

const FINEST = 1 / 32;
const AT = [310, 80];

let made;

afterEach(() => unmount(made));

async function mount(options) {
  made = await mountNext(WSIViewport, 0, { withinSlide: true, ...options });
  made.viewport.resetViewState();

  return made;
}

function expectClose(actual, expected, precision) {
  expected.forEach((value, axis) =>
    expect(actual[axis]).toBeCloseTo(value, precision)
  );
}

/** Ways to ask for a zoom past the limit about a point of the canvas. */
const ZOOMS_AT = {
  'setZoom of a level': (viewport) =>
    viewport.setZoom(viewport.getZoom() + 9, AT),
  'setViewFraming with an anchor': (viewport) =>
    viewport.setViewFraming({ zoom: 1e6 }, { anchorCanvas: AT }),
};

describe('The zoom into a whole slide viewport', () => {
  it.each(Object.entries(ZOOMS_AT))(
    'with %s stops at the limit, over the same point of the slide',
    async (_, zoom) => {
      const { viewport, view } = await mount();

      viewport.setViewFraming({ zoom: 1500, pan: [20, -30], rotation: 25 });

      const tissue = viewport.canvasToWorld(AT);

      zoom(viewport);
      expect(view.getResolution()).toBeCloseTo(FINEST, 12);
      expectClose(viewport.worldToCanvas(tissue), AT, 0);

      // Again, from the limit: nothing moves.
      const centre = view.getCenter();

      zoom(viewport);
      zoom(viewport);
      expect(view.getResolution()).toBeCloseTo(FINEST, 12);
      expectClose(view.getCenter(), centre, 6);
    }
  );

  it('keeps the zoom of the limit through a pan', async () => {
    const { viewport, view } = await mount();

    viewport.setViewFraming({ zoom: 1e6, pan: [10, 10] });

    const tissue = viewport.canvasToWorld(AT);
    const [x, y] = viewport.getPan();

    viewport.setPan([x + 24, y - 16]);
    expect(view.getResolution()).toBeCloseTo(FINEST, 12);
    expectClose(viewport.worldToCanvas(tissue), [AT[0] + 24, AT[1] - 16], 0);
  });

  it('takes a stored view that is further in to the limit, at the same place', async () => {
    const { viewport, view } = await mount();
    const centerIndex = [12000, -7000];

    viewport.setViewState({ centerIndex, resolution: FINEST / 40 });
    expect(view.getResolution()).toBeCloseTo(FINEST, 12);
    expectClose(view.getCenter(), centerIndex, 6);
    expect(viewport.getViewState().resolution).toBeCloseTo(FINEST, 12);

    // The same in the framing, whose pan goes with the zoom that it stops at.
    const { zoom, pan } = viewport.getViewFraming();

    viewport.resetViewState();
    viewport.setViewFraming({ zoom: zoom * 40, pan });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(zoom, 6);
    expectClose(view.getCenter(), centerIndex, 3);
  });

  it('stops a zoom level of the view state at the limit', async () => {
    const { viewport, view } = await mount();

    viewport.setViewState({ zoom: 60 });
    expect(view.getResolution()).toBeCloseTo(FINEST, 12);
    expect(viewport.getZoom()).toBeCloseTo(view.getZoom(), 12);
  });

  it('counts its zoom levels as before', async () => {
    const { viewport } = await mount();

    // Level 0 of the stand-in is a resolution of 32.
    viewport.setZoom(3);
    expect(viewport.getZoom()).toBeCloseTo(3, 12);
    expect(viewport.getViewState().resolution).toBeCloseTo(4, 12);
  });

  it('zooms out from the limit at once', async () => {
    const { viewport, view } = await mount();

    viewport.setViewFraming({ zoom: 1e6 });
    viewport.setZoom(viewport.getZoom() - 1);
    expect(view.getResolution()).toBeCloseTo(FINEST * 2, 12);
  });
});

describe('A slide with fewer pixels than the limit needs to fill the viewport', () => {
  // It fits at 40 CSS pixels for one of the slide.
  const size = [10, 7];
  const FIT = 10 / WIDTH;

  it('still fills it, and shows no larger', async () => {
    const { viewport, view } = await mount({ size });

    expect(FIT).toBeLessThan(FINEST);
    expect(view.getResolution()).toBeCloseTo(FIT, 12);
    expect(viewport.getViewFraming().zoom).toBeCloseTo(1, 9);

    viewport.setViewFraming({ zoom: 5 }, { anchorCanvas: AT });
    expect(view.getResolution()).toBeCloseTo(FIT, 12);
    expectClose(viewport.getPan(), [0, 0], 6);
  });

  it('keeps its place when it is panned, turned and turned back', async () => {
    const { viewport, view } = await mount({ size });

    viewport.setPan([15, 0]);
    expect(view.getResolution()).toBeCloseTo(FIT, 12);
    viewport.setViewFraming({ rotation: 45 });
    expect(view.getResolution()).toBeLessThan(FIT);

    const turned = view.getResolution();

    viewport.setPan([5, 5]);
    expect(view.getResolution()).toBeCloseTo(turned, 12);
    viewport.setViewFraming({ rotation: 0 });
    viewport.setViewFraming({ zoom: 1 });
    expect(view.getResolution()).toBeCloseTo(FIT, 12);
    expectClose(viewport.getPan(), [0, 0], 6);
  });

  it('has the limit again in a viewport that is smaller', async () => {
    const { viewport, view, element } = await mount({ size });

    element.clientWidth = WIDTH / 4;
    element.clientHeight = HEIGHT / 4;
    viewport.resize();
    viewport.resetViewState();
    expect(view.getResolution()).toBeCloseTo(FIT * 4, 12);
    viewport.setViewFraming({ zoom: 100 });
    expect(view.getResolution()).toBeCloseTo(FINEST, 12);
  });
});

describe('A zoom out past the whole slide', () => {
  const frame = () => new Promise(requestAnimationFrame);

  it.each([
    ['setViewFraming', (viewport) => viewport.setViewFraming({ zoom: 0.4 })],
    ['setZoom', (viewport) => viewport.setZoom(viewport.getZoom() - 2)],
    [
      'setViewState',
      (viewport) =>
        viewport.setViewState({
          resolution: viewport.getViewState().resolution * 3,
        }),
    ],
  ])(
    'with %s stops there, also for the next size of the viewport',
    async (_, zoomOut) => {
      const { viewport, view, element } = await mount();
      const fit = view.getResolution();

      viewport.setViewFraming({ zoom: 1.5 });
      await frame();
      zoomOut(viewport);
      expect(view.getResolution()).toBeCloseTo(fit, 9);
      await frame();
      await frame();

      // The tissue keeps its size on the screen, so the slide is cut off.
      element.clientWidth = WIDTH / 2;
      element.clientHeight = HEIGHT / 2;
      viewport.resize();
      expect(view.getResolution()).toBeCloseTo(fit, 9);
    }
  );
});
