import { describe, it, expect, afterEach } from '@jest/globals';
import { Events } from '../src/enums';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import {
  HEIGHT,
  WIDTH,
  mountNext,
  remountNext,
  unmount,
} from './utils/wsiStandIn';

/**
 * The microscopy viewer moves its map by itself: with its own wheel, pinch and
 * box zoom, by a drag in the overview, and when it gets another size. Each such
 * move fires CAMERA_MODIFIED at the next frame of the map, as a move of a tool
 * does at once, so that a linked viewport follows it.
 */

const mounted = [];

afterEach(() => {
  mounted.splice(0).forEach(unmount);
});

async function mount(options) {
  const made = await mountNext(WSIViewport, 0.4, {
    withinSlide: true,
    ...options,
  });
  const events = [];

  mounted.push(made);
  made.element.addEventListener(Events.CAMERA_MODIFIED, ({ detail }) =>
    events.push(detail)
  );
  await nextFrame();

  return { ...made, events };
}

const nextFrame = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  );

function setSize({ element }, width, height) {
  element.clientWidth = width;
  element.clientHeight = height;
}

const place = ({ focalPoint, parallelScale, rotation }) => [
  ...focalPoint,
  parallelScale,
  rotation,
];

describe('A move of the map that no tool and no call made', () => {
  it('fires one CAMERA_MODIFIED for each frame that shows another view', async () => {
    const { viewport, view, map, events } = await mount();
    const before = viewport.getResolvedView().toICamera();

    expect(events).toHaveLength(0);

    view.setResolution(8);
    view.setCenter([9000, -9000]);
    expect(events).toHaveLength(0);
    await nextFrame();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      cause: 'view',
      viewportId: viewport.id,
      renderingEngineId: viewport.renderingEngineId,
    });
    expect(place(events[0].previousCamera)).toEqual(place(before));
    expect(place(events[0].camera)).toEqual(
      place(viewport.getResolvedView().toICamera())
    );

    // A frame that only draws a tile that came.
    map.dispatch('postrender');
    expect(events).toHaveLength(1);

    view.setRotation(1);
    await nextFrame();
    expect(events).toHaveLength(2);
    expect(place(events[1].previousCamera)).toEqual(place(events[0].camera));
  });

  it('fires before the IMAGE_RENDERED of its frame, as on every viewport type', async () => {
    const { element, view } = await mount();
    const order = [];

    [Events.CAMERA_MODIFIED, Events.IMAGE_RENDERED].forEach((name) =>
      element.addEventListener(name, () => order.push(name))
    );
    view.setResolution(8);
    await nextFrame();

    expect(order).toEqual([Events.CAMERA_MODIFIED, Events.IMAGE_RENDERED]);
  });

  it('is told before a call that comes in the same frame, and the call once', async () => {
    const { viewport, view, events } = await mount();

    view.setResolution(8);
    viewport.setPan([30, 20]);

    expect(events).toHaveLength(2);
    expect(events[0].camera.parallelScale).toBeCloseTo(
      2 * events[0].previousCamera.parallelScale,
      6
    );
    expect(place(events[1].previousCamera)).toEqual(place(events[0].camera));

    await nextFrame();
    expect(events).toHaveLength(2);
  });

  it('is silent with suppressEvents, and after the viewport is gone', async () => {
    const quiet = await mount({ defaultOptions: { suppressEvents: true } });
    const gone = await mount();

    quiet.view.setResolution(8);
    gone.view.setResolution(8);
    gone.viewport.destroy();
    await nextFrame();

    expect(quiet.events).toHaveLength(0);
    expect(gone.events).toHaveLength(0);
  });

  it('does not count another slide in the same viewport as a move', async () => {
    const { viewport, events } = await mount();

    await remountNext(viewport, 0.4);
    await nextFrame();
    viewport.setViewFraming({ zoom: 2 });

    expect(events).toHaveLength(1);
  });
});

describe('Another size of a whole slide viewport', () => {
  it('fires one CAMERA_MODIFIED with the cause resize', async () => {
    const made = await mount();
    const { viewport, events } = made;

    setSize(made, 600, 500);
    viewport.resize();

    expect(events.map(({ cause }) => cause)).toEqual(['resize']);
    expect(events[0].previousCamera.parallelScale / HEIGHT).toBeCloseTo(
      events[0].camera.parallelScale / 500,
      9
    );

    viewport.resize();
    await nextFrame();
    expect(events).toHaveLength(1);
  });

  it('fires nothing for a viewport that is hidden and shown again', async () => {
    const made = await mount();
    const { viewport, events } = made;

    setSize(made, 0, 0);
    viewport.resize();
    await nextFrame();
    setSize(made, WIDTH, HEIGHT);
    viewport.resize();
    await nextFrame();

    expect(events).toHaveLength(0);
  });

  it('tells of a view that was set while it was hidden only once', async () => {
    const made = await mount();
    const { viewport, events } = made;

    setSize(made, 0, 0);
    viewport.resize();
    viewport.setViewState({ centerIndex: [15000, -15000] });
    expect(events).toHaveLength(1);

    setSize(made, WIDTH, HEIGHT);
    viewport.resize();
    await nextFrame();
    expect(events).toHaveLength(1);
  });
});
