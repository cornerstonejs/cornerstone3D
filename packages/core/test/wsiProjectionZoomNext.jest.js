import { describe, it, expect, afterEach } from '@jest/globals';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import { viewportProjection } from '../src/RenderingEngine/Viewports/viewportProjection';
import {
  COLUMNS,
  HEIGHT,
  ROWS,
  WIDTH,
  mountNext,
  unmount,
} from './utils/wsiStandIn';

/** The map resolution of the stand-in at map zoom level 0. */
const MAX_RESOLUTION = 32;

/**
 * The resolution at which the microscopy viewer fits the slide of the
 * stand-in to the canvas of 400 by 300 pixels, as `View.fit` computes it for
 * the extent of the map projection `[0, -ROWS, COLUMNS, 0]` turned by the
 * rotation of the slide: the larger of the two ratios of the turned extent
 * to the canvas.
 */
function fitResolution(slideRotation) {
  const cos = Math.abs(Math.cos(slideRotation));
  const sin = Math.abs(Math.sin(slideRotation));
  const width = COLUMNS * cos + ROWS * sin;
  const height = COLUMNS * sin + ROWS * cos;

  return Math.max(width / WIDTH, height / HEIGHT);
}

/** The zoom and the pan of a viewport from the projection service. */
function zoomPanOf(viewport) {
  return viewportProjection.getFraming(viewport, {
    selector: { zoom: true, pan: true },
  });
}

/** Applies a presentation patch through the projection service. */
function present(viewport, presentation, options) {
  viewport.setViewState(
    viewportProjection.withFraming(viewport, presentation, undefined, options)
  );
}

function expectClose(actual, expected, precision = 3) {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, index) =>
    expect(value).toBeCloseTo(expected[index], precision)
  );
}

/**
 * Gives the map view a finest and a coarsest resolution, as `setMaxZoom` and
 * `setMinZoom` of the OpenLayers view do. The view stops the resolution there,
 * also for a zoom level, and does not correct the centre for it.
 */
function limitResolution(view, finest, coarsest) {
  const setResolution = view.setResolution;
  const limit = (resolution) =>
    Math.min(Math.max(resolution, finest), coarsest);

  view.getMinResolution = () => finest;
  view.getMaxResolution = () => coarsest;
  view.getConstrainedResolution = limit;
  view.setResolution = (resolution) => setResolution(limit(resolution));
  view.setZoom = (zoom) => view.setResolution(view.getResolutionForZoom(zoom));
}

const mounted = [];

async function track(promise) {
  const made = await promise;

  mounted.push(made);

  return made;
}

afterEach(() => {
  mounted.splice(0).forEach(unmount);
});

describe('The zoom of a direct next whole slide viewport in the projection service', () => {
  [0, 0.4].forEach((slideRotation) => {
    it(`is a factor against the fit of the microscopy viewer, for a slide turned by ${slideRotation}: 1 at the fit, 2 at half its resolution`, async () => {
      const { viewport, view } = await track(
        mountNext(WSIViewport, slideRotation)
      );
      const fit = fitResolution(slideRotation);

      expect(zoomPanOf(viewport).zoom).toBeCloseTo(
        fit / view.getResolution(),
        6
      );

      view.setResolution(fit);
      expect(zoomPanOf(viewport).zoom).toBeCloseTo(1, 9);

      view.setResolution(fit / 2);
      expect(zoomPanOf(viewport).zoom).toBeCloseTo(2, 9);

      view.setResolution(fit * 4);
      expect(zoomPanOf(viewport).zoom).toBeCloseTo(0.25, 9);
    });
  });

  it('does not change when the view turns: the fit is the one of the slide as the viewer turns it', async () => {
    const { viewport, view } = await track(mountNext(WSIViewport, 0.4));
    const before = zoomPanOf(viewport).zoom;

    viewport.setViewState({ rotation: 30 });

    expect(view.getRotation()).not.toBeCloseTo(0.4, 3);
    expect(zoomPanOf(viewport).zoom).toBeCloseTo(before, 9);
  });

  it('takes the snap of the fit of a map view that snaps resolutions, as View.fit does', async () => {
    const { viewport, view } = await track(mountNext(WSIViewport, 0));

    view.getConstrainedResolution = (resolution, direction) => {
      expect(direction).toBe(1);

      return 2 ** Math.ceil(Math.log2(resolution));
    };
    view.setResolution(128);

    expect(fitResolution(0)).toBe(100);
    expect(zoomPanOf(viewport).zoom).toBeCloseTo(1, 9);
  });

  it('writes a zoom as a factor against the fit: zoom 2 sets half the fit resolution, about an anchor point', async () => {
    const { viewport, view } = await track(mountNext(WSIViewport, 0.4));
    const anchor = [310, 80];
    const underAnchor = viewport.canvasToWorld(anchor);

    present(viewport, { zoom: 2 }, { anchorCanvas: anchor });

    expect(view.getResolution()).toBeCloseTo(fitResolution(0.4) / 2, 6);
    expect(zoomPanOf(viewport).zoom).toBeCloseTo(2, 6);
    expectClose(viewport.worldToCanvas(underAnchor), anchor);
  });

  describe.each([
    ['finest', 1.5, 1],
    ['coarsest', 8, -1],
  ])('past the %s resolution of the map', (_, limit, direction) => {
    // The first zoom goes past the limit, the others start from it.
    const factors = [8, 1.1, 1.1].map((factor) => factor ** direction);

    it.each([0, 0.4])(
      'keeps the point under an anchor, for a slide turned by %d',
      async (slideRotation) => {
        const { viewport, view } = await track(
          mountNext(WSIViewport, slideRotation)
        );
        const anchor = [310, 80];
        const underAnchor = viewport.canvasToWorld(anchor);

        limitResolution(view, 1.5, 8);

        factors.forEach((factor) => {
          const { zoom } = zoomPanOf(viewport);

          present(viewport, { zoom: zoom * factor }, { anchorCanvas: anchor });

          expect(view.getResolution()).toBe(limit);
          expectClose(viewport.worldToCanvas(underAnchor), anchor);
        });

        viewport.setZoom(viewport.getZoom() + direction, anchor);

        expect(view.getResolution()).toBe(limit);
        expectClose(viewport.worldToCanvas(underAnchor), anchor);
      }
    );

    it('pans by canvas pixels of the map', async () => {
      const { viewport, view } = await track(mountNext(WSIViewport, 0.4));

      limitResolution(view, 1.5, 8);

      [
        () =>
          present(viewport, { zoom: zoomPanOf(viewport).zoom * factors[0] }),
        () => viewport.setZoom(viewport.getZoom() + 3 * direction),
        () => viewport.setViewState({ resolution: limit / factors[0] }),
      ].forEach((zoomPastLimit) => {
        zoomPastLimit();

        const { zoom, pan } = zoomPanOf(viewport);
        const world = viewport.canvasToWorld([150, 120]);

        present(viewport, { pan: [pan[0] + 40 / zoom, pan[1] - 20 / zoom] });

        expect(view.getResolution()).toBe(limit);
        expectClose(viewport.worldToCanvas(world), [190, 100]);
      });
    });

    it('writes the pan that comes with the zoom', async () => {
      const { viewport, view } = await track(mountNext(WSIViewport, 0.4));

      limitResolution(view, 1.5, 8);

      [
        { pan: [10, -5] },
        { worldPan: [20, -10] },
        { pan: [10, -5], rotation: 30 },
      ].forEach((framing) => {
        present(viewport, {
          zoom: zoomPanOf(viewport).zoom * factors[0],
          ...framing,
        });

        const written = viewport.getViewFraming();

        expect(view.getResolution()).toBe(limit);
        Object.keys(framing).forEach((key) =>
          expectClose([written[key]].flat(), [framing[key]].flat())
        );
      });
    });
  });

  it('writes a zoom and a pan together: the pan is in canvas pixels divided by the zoom', async () => {
    const { viewport } = await track(mountNext(WSIViewport, 0.4));
    const centre = [WIDTH / 2, HEIGHT / 2];

    present(viewport, { zoom: 3, pan: [10, -5] });

    const { zoom, pan } = zoomPanOf(viewport);

    expect(zoom).toBeCloseTo(3, 6);
    expectClose(pan, [10, -5]);

    const slideCentre = viewport.canvasToWorld([
      centre[0] + pan[0] * zoom,
      centre[1] + pan[1] * zoom,
    ]);

    present(viewport, { pan: [0, 0] });

    expectClose(viewport.worldToCanvas(slideCentre), centre);
  });

  it('gives the pan in pixels of the canvas now in the metrics of its snapshot, and only the keys of a selector', async () => {
    const { viewport } = await track(mountNext(WSIViewport, 0.4));

    present(viewport, { zoom: 3, pan: [10, -5] });

    const { metrics } = viewportProjection.get(viewport);

    expectClose(metrics.canvasPan, [30, -15]);
    expect(metrics).not.toHaveProperty('pan');
    expect(metrics).not.toHaveProperty('rawPan');
    expect(viewport.getViewFraming({ zoom: true })).toEqual({
      zoom: expect.closeTo(3, 6),
    });
    expect(viewport.getViewFraming({ flipVertical: true })).toEqual({});
  });

  it('leaves getZoom and setZoom with the zoom level of the map', async () => {
    const { viewport, view } = await track(mountNext(WSIViewport, 0.4));

    expect(viewport.getZoom()).toBeCloseTo(
      Math.log2(MAX_RESOLUTION / view.getResolution()),
      9
    );

    viewport.setZoom(5);

    expect(view.getResolution()).toBeCloseTo(MAX_RESOLUTION / 2 ** 5, 9);
    expect(viewport.getZoom()).toBeCloseTo(5, 9);
    expect(zoomPanOf(viewport).zoom).toBeCloseTo(
      fitResolution(0.4) / (MAX_RESOLUTION / 2 ** 5),
      6
    );
  });
});
