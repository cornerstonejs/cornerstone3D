import { describe, it, expect, afterEach } from '@jest/globals';
import { Events } from '../src/enums';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import {
  COLUMNS,
  HEIGHT,
  ROWS,
  WIDTH,
  mountNext,
  unmount,
} from './utils/wsiStandIn';

/**
 * A reset of a slide shows the whole slide, as a reset of an image, a volume
 * and a video shows the whole picture. Its options mean what they mean on a
 * planar viewport.
 */

const SLIDE_ROTATION = 0.4;
const MOVED = { zoom: 8, pan: [30, -20], rotation: 35 };

let made;

afterEach(() => unmount(made));

async function mount({ withinSlide = true, slideRotation = 0 } = {}) {
  made = await mountNext(WSIViewport, slideRotation, { withinSlide });

  return made;
}

function setSize(width, height) {
  made.element.clientWidth = width;
  made.element.clientHeight = height;
}

/** The resolution at which the whole slide fits a canvas. */
const fitOf = (width = WIDTH, height = HEIGHT) =>
  Math.max(COLUMNS / width, ROWS / height);

function expectWholeSlide(width, height) {
  const { viewport, view } = made;
  const { zoom, pan, rotation } = viewport.getViewFraming();

  expect(zoom).toBeCloseTo(1, 9);
  expect(pan[0]).toBeCloseTo(0, 6);
  expect(pan[1]).toBeCloseTo(0, 6);
  expect(rotation).toBeCloseTo(0, 9);
  expect(view.getResolution()).toBeCloseTo(fitOf(width, height), 9);
  expect(view.getCenter()[0]).toBeCloseTo(COLUMNS / 2, 6);
  expect(view.getCenter()[1]).toBeCloseTo(-ROWS / 2, 6);
}

/** The camera events of the viewport from now on, by name. */
function recordCameraEvents() {
  const events = [];

  [Events.CAMERA_MODIFIED, Events.CAMERA_RESET].forEach((name) =>
    made.element.addEventListener(name, ({ detail }) =>
      events.push({ name, detail })
    )
  );

  return events;
}

describe('A reset of a whole slide viewport', () => {
  it('shows the whole slide again, with one camera event and one reset event', async () => {
    const { viewport } = await mount();

    viewport.setViewFraming(MOVED);

    const before = viewport.getResolvedView().toICamera();
    const events = recordCameraEvents();

    expect(viewport.resetViewState()).toBe(true);
    expectWholeSlide();
    // Also not a second one with the frame that the map draws of it.
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);

    expect(events.map(({ name }) => name)).toEqual([
      Events.CAMERA_MODIFIED,
      Events.CAMERA_RESET,
    ]);
    expect(events[0].detail.previousCamera).toEqual(before);
    events.forEach(({ detail }) =>
      expect(detail.camera).toEqual(viewport.getResolvedView().toICamera())
    );
  });

  it('is what reset() does too', async () => {
    const { viewport } = await mount();

    viewport.setViewFraming(MOVED);
    viewport.reset();
    expectWholeSlide();
  });

  it('gives the orientation of the file back', async () => {
    const { viewport, view } = await mount({
      withinSlide: false,
      slideRotation: SLIDE_ROTATION,
    });

    viewport.setViewFraming(MOVED);
    viewport.resetViewState();
    expect(view.getRotation()).toBeCloseTo(SLIDE_ROTATION, 12);
    expect(viewport.getViewFraming().zoom).toBeCloseTo(1, 9);
  });

  it('fits the slide to the size that the viewport has now', async () => {
    const { viewport } = await mount();

    viewport.setViewFraming(MOVED);
    setSize(200, 260);
    viewport.resize();
    viewport.resetViewState();
    expectWholeSlide(200, 260);
  });

  it('makes a slide small again that was turned at the fit and then resized', async () => {
    const { viewport } = await mount();

    viewport.setViewFraming({ zoom: 1, pan: [0, 0] });
    viewport.setViewFraming({ rotation: 45 });
    setSize(WIDTH, HEIGHT + 1);
    viewport.resize();
    viewport.resetViewState();
    expectWholeSlide(WIDTH, HEIGHT + 1);
  });

  it('while the viewport is hidden fits the slide to the size that it shows with', async () => {
    const { viewport } = await mount();

    viewport.setViewFraming(MOVED);
    setSize(0, 0);
    viewport.resetViewState();
    setSize(200, 100);
    viewport.resize();
    expectWholeSlide(200, 100);
  });

  it('fits a resized slide when the engine is told not to keep the camera', async () => {
    const { viewport } = await mount();

    viewport.setViewFraming(MOVED);
    setSize(200, 100);
    viewport.resizeForRenderingEngine({ keepCamera: false });
    expectWholeSlide(200, 100);
  });

  it('ends a zoom of the microscopy viewer that is still running', async () => {
    const { viewport, view } = await mount();
    let isAnimating = true;

    view.cancelAnimations = () => {
      isAnimating = false;
    };
    viewport.resetViewState();
    expect(isAnimating).toBe(false);
  });

  it('of a viewport without a slide drops the view that was set for the next one', async () => {
    const element = document.createElement('div');
    const viewport = new WSIViewport({
      id: 'empty',
      element,
      renderingEngineId: 'renderingEngine',
    });

    viewport.setViewState({ rotation: 30, resolution: 5, centerIndex: [1, 2] });
    expect(viewport.resetViewState()).toBe(true);
    expect(viewport.getViewState()).toEqual({
      rotation: 0,
      resolution: undefined,
      centerIndex: undefined,
      zoom: undefined,
    });
    made = { viewport, element };
  });

  describe('of a part of the view', () => {
    it('keeps the zoom with resetZoom: false', async () => {
      const { viewport } = await mount();

      viewport.setViewFraming(MOVED);
      viewport.resetViewState({ resetZoom: false });

      const { zoom, pan, rotation } = viewport.getViewFraming();

      expect(zoom).toBeCloseTo(MOVED.zoom, 9);
      expect(pan[0]).toBeCloseTo(0, 6);
      expect(pan[1]).toBeCloseTo(0, 6);
      expect(rotation).toBeCloseTo(0, 9);
    });

    it('keeps the point at the centre with resetPan: false', async () => {
      const { viewport, view } = await mount({ withinSlide: false });

      viewport.setViewFraming(MOVED);

      const centre = view.getCenter();

      viewport.resetViewState({ resetPan: false });
      expect(view.getCenter()[0]).toBeCloseTo(centre[0], 6);
      expect(view.getCenter()[1]).toBeCloseTo(centre[1], 6);
      expect(viewport.getViewFraming().zoom).toBeCloseTo(1, 9);
      expect(viewport.getRotation()).toBeCloseTo(0, 9);
    });

    it('keeps the rotation with resetRotation: false', async () => {
      const { viewport } = await mount();

      viewport.setViewFraming(MOVED);
      viewport.resetViewState({ resetRotation: false });

      const { zoom, pan, rotation } = viewport.getViewFraming();

      expect(rotation).toBeCloseTo(MOVED.rotation, 9);
      expect(pan[0]).toBeCloseTo(0, 6);
      expect(pan[1]).toBeCloseTo(0, 6);
      // The map shows no border of a turned slide, so it shows it larger.
      expect(zoom).toBeGreaterThan(1);
      expect(zoom).toBeLessThan(2);
    });
  });
});
