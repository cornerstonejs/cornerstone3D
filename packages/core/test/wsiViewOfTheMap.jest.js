import { describe, it, expect, afterEach, beforeEach } from '@jest/globals';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import { mountNext, unmount } from './utils/wsiStandIn';

/**
 * The map of the microscopy viewer changes its view by itself: the viewer fits
 * the slide again once its map has a size, and a drag in the overview moves
 * the view. The viewport reads the map, so a change of one part of the view
 * keeps the others as the map shows them.
 */

const SLIDE_ROTATION = 0.4;
const MAP = { center: [7000, -9000], resolution: 5, turn: 0.2 };

let made;

beforeEach(async () => {
  made = await mountNext(WSIViewport, SLIDE_ROTATION);
  made.view.setCenter(MAP.center);
  made.view.setResolution(MAP.resolution);
  made.view.setRotation(SLIDE_ROTATION + MAP.turn);
});

afterEach(() => {
  unmount(made);
});

function expectMap({
  center = MAP.center,
  resolution = MAP.resolution,
  turn = MAP.turn,
}) {
  const { view } = made;

  expect(view.getCenter()[0]).toBeCloseTo(center[0], 6);
  expect(view.getCenter()[1]).toBeCloseTo(center[1], 6);
  expect(view.getResolution()).toBeCloseTo(resolution, 6);
  expect(view.getRotation()).toBeCloseTo(SLIDE_ROTATION + turn, 9);
}

/** The angle of the map in the degrees of the view state. */
const TURN_DEGREES = (MAP.turn * 180) / Math.PI;

describe('A whole slide viewport whose map changed its view by itself', () => {
  it('gives the view of the map as its view state, its framing and its camera', () => {
    const { viewport } = made;
    const { centerIndex, resolution, rotation } = viewport.getViewState();

    expect(centerIndex).toEqual(MAP.center);
    expect(resolution).toBe(MAP.resolution);
    expect(rotation).toBeCloseTo(TURN_DEGREES, 9);
    expect(viewport.getViewFraming().rotation).toBeCloseTo(TURN_DEGREES, 9);
    expect(viewport.getResolvedView().toICamera().rotation).toBeCloseTo(
      TURN_DEGREES,
      9
    );
  });

  it('keeps the zoom and the rotation of the map when a framing sets the pan', () => {
    made.viewport.setViewFraming({ pan: [0, 0] });

    expectMap({ center: made.view.getCenter() });
    expect(made.viewport.getViewFraming().pan[0]).toBeCloseTo(0, 6);
    expect(made.viewport.getViewFraming().pan[1]).toBeCloseTo(0, 6);
  });

  it('keeps the zoom and the centre of the map when a framing sets the rotation', () => {
    made.viewport.setViewFraming({ rotation: 90 });

    expectMap({ turn: Math.PI / 2 });
  });

  it('keeps the centre and the rotation of the map when a framing or setZoom sets the zoom', () => {
    const { viewport, view } = made;
    const { zoom } = viewport.getViewFraming();

    viewport.setViewFraming({ zoom: zoom * 2 });

    expectMap({ resolution: MAP.resolution / 2 });

    view.setCenter(MAP.center);
    view.setResolution(MAP.resolution);
    viewport.setZoom(viewport.getZoom() + 1);

    expectMap({ resolution: MAP.resolution / 2 });
  });

  it('keeps a zoom level of the map below 0 when a framing sets the pan', () => {
    made.view.setResolution(100);
    expect(made.view.getZoom()).toBeLessThan(0);

    for (const pan of [
      [10, 20],
      [30, 40],
    ]) {
      made.viewport.setViewFraming({ pan });
      made.viewport.getRotation();
    }

    expect(made.view.getResolution()).toBeCloseTo(100, 6);
  });
});
