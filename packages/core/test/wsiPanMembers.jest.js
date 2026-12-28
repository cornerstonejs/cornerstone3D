import { describe, it, expect, afterEach } from '@jest/globals';
import { Events } from '../src/enums';
import { viewportHasPan } from '../src/RenderingEngine/Viewports';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import {
  COLUMNS,
  HEIGHT,
  ORIGIN,
  ROWS,
  SPACING,
  WIDTH,
  mountNext,
  unmount,
} from './utils/wsiStandIn';

/**
 * `getPan()` and `setPan()` of a whole slide viewport: canvas pixels on the
 * screen, from the centre of the canvas to the centre of the slide.
 */

const CENTRE = [WIDTH / 2, HEIGHT / 2];

/** The centre of the slide in world coordinates. */
const SLIDE_CENTRE = [
  ORIGIN[0] + (COLUMNS / 2) * SPACING,
  ORIGIN[1] + (ROWS / 2) * SPACING,
  ORIGIN[2],
];

const mounted = [];

afterEach(() => {
  mounted.splice(0).forEach(unmount);
});

/** Mounts the slide of the stand-in, turned by the viewer by an angle. */
async function mount(slideRotation = 0, options = undefined) {
  const made = await mountNext(WSIViewport, slideRotation, options);

  mounted.push(made);

  return made;
}

/** Makes a whole slide viewport that shows nothing. */
function createEmpty() {
  const element = document.createElement('div');

  Object.defineProperty(element, 'clientWidth', { value: WIDTH });
  Object.defineProperty(element, 'clientHeight', { value: HEIGHT });
  document.body.appendChild(element);

  const viewport = new WSIViewport({
    id: 'wsiEmpty',
    element,
    renderingEngineId: 'renderingEngine',
  });

  mounted.push({ viewport, element });

  return viewport;
}

/** Gives the element and its canvas a size in CSS pixels. */
function setSize(element, width, height) {
  const canvas = element.querySelector('canvas');

  element.clientWidth = width;
  element.clientHeight = height;
  canvas.clientWidth = width;
  canvas.clientHeight = height;
}

function expectClose(actual, expected, precision = 3) {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, index) =>
    expect(value).toBeCloseTo(expected[index], precision)
  );
}

/** Where the centre of the slide shows, from the centre of the canvas. */
function shownPan(viewport) {
  const point = viewport.worldToCanvas(SLIDE_CENTRE);

  return [point[0] - CENTRE[0], point[1] - CENTRE[1]];
}

/** The centre, the resolution and the rotation of the map now. */
function poseOf(view) {
  return [...view.getCenter(), view.getResolution(), view.getRotation()];
}

/** The type and the cause of each camera event of a viewport. */
function recordCameraEvents(viewport) {
  const events = [];

  [Events.CAMERA_MODIFIED, Events.CAMERA_RESET].forEach((type) =>
    viewport.element.addEventListener(type, ({ detail }) =>
      events.push([type, detail.cause])
    )
  );

  return events;
}

describe('getPan and setPan of a whole slide viewport', () => {
  it('gives [0, 0] before a slide is mounted, and setPan does nothing then', () => {
    const viewport = createEmpty();
    const events = recordCameraEvents(viewport);
    const before = { ...viewport.getViewState() };

    expect(viewportHasPan(viewport)).toBe(true);
    expect(viewport.getPan()).toEqual([0, 0]);

    viewport.setPan([30, 10]);

    expect(viewport.getPan()).toEqual([0, 0]);
    expect(viewport.getViewState()).toEqual(before);
    expect(events).toEqual([]);
  });

  it('is measured from the centre of the slide, not from the view at the mount', async () => {
    const { viewport, view } = await mount();

    // The view of the stand-in starts away from the centre of the slide.
    expectClose(viewport.getPan(), shownPan(viewport));
    expect(Math.hypot(...viewport.getPan())).toBeGreaterThan(100);

    view.setCenter([COLUMNS / 2, -ROWS / 2]);

    expectClose(viewport.getPan(), [0, 0]);
  });

  [0, 0.4, -Math.PI / 2].forEach((slideRotation) => {
    [0, 90, 30].forEach((rotation) => {
      it(`is in canvas pixels on the screen on a slide turned by ${slideRotation.toFixed(2)} rad and a view turned by ${rotation} degrees, at each zoom`, async () => {
        const { viewport, view } = await mount(slideRotation);

        viewport.setViewState({ rotation });

        [0.5, 1, 4].forEach((zoom) => {
          viewport.setViewFraming({ zoom });
          viewport.setPan([40, -25]);

          expectClose(viewport.getPan(), [40, -25]);
          expectClose(shownPan(viewport), [40, -25]);
          expect(viewport.getViewFraming().zoom).toBeCloseTo(zoom, 6);
          expectClose(viewport.getViewFraming().pan, [40 / zoom, -25 / zoom]);
          expect(viewport.getRotation()).toBeCloseTo(rotation, 6);
          expect(view.getRotation()).toBeCloseTo(
            slideRotation + (rotation * Math.PI) / 180,
            9
          );

          const under = viewport.canvasToWorld([120, 90]);

          viewport.setPan([40 + 35, -25 + 15]);

          expectClose(viewport.worldToCanvas(under), [155, 105]);
        });
      });
    });
  });

  it('changes nothing with setPan(getPan())', async () => {
    const { viewport, view } = await mount(0.4);

    viewport.setViewState({ rotation: 30 });
    viewport.setZoom(4.3, [310, 80]);

    const pose = poseOf(view);

    for (let turn = 0; turn < 5; turn++) {
      viewport.setPan(viewport.getPan());
    }

    expectClose(poseOf(view), pose, 6);
  });

  it('keeps the zoom that the map has now, also when the map changed it by itself', async () => {
    const { viewport, view } = await mount();

    // As the microscopy viewer does when its map gets a size after the mount.
    view.setResolution(50);
    view.setRotation(0.2);

    viewport.setPan([12, 8]);

    expect(view.getResolution()).toBeCloseTo(50, 6);
    expect(view.getRotation()).toBeCloseTo(0.2, 9);
    expectClose(viewport.getPan(), [12, 8]);
  });

  it('draws once and fires one CAMERA_MODIFIED with cause view, and none with suppressEvents', async () => {
    const { viewport, map } = await mount();
    const events = recordCameraEvents(viewport);
    let draws = 0;

    map.render = () => {
      draws++;
    };
    viewport.setPan([10, 20]);

    expect(draws).toBe(1);
    expect(events).toEqual([[Events.CAMERA_MODIFIED, 'view']]);

    const silent = await mount(0, { defaultOptions: { suppressEvents: true } });
    const none = recordCameraEvents(silent.viewport);

    silent.viewport.setPan([10, 20]);

    expectClose(silent.viewport.getPan(), [10, 20]);
    expect(none).toEqual([]);
  });

  [
    [0, 0],
    [0, HEIGHT],
  ].forEach(([width, height]) => {
    it(`is measured at the last size while the element is ${width} by ${height} pixels`, async () => {
      const { viewport, element } = await mount(0.4);

      viewport.setPan([40, 20]);
      setSize(element, width, height);

      expectClose(viewport.getPan(), [40, 20]);

      viewport.setPan([-15, 5]);

      expectClose(viewport.getPan(), [-15, 5]);

      setSize(element, WIDTH, HEIGHT);
      viewport.resize();

      expectClose(viewport.getPan(), [-15, 5]);
      expectClose(shownPan(viewport), [-15, 5]);
    });
  });
});
