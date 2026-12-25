import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { server } from 'vitest/browser';
import {
  cache,
  displaySetRegistry,
  Enums,
  init,
  RenderingEngine,
  type Types,
  type WSIViewport,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import { recordEvents } from './harness';
import { drag, fingers, wheel } from './harness/browserInput';
import {
  importMicroscopyViewer,
  loadMicroscopyViewer,
  registerSlide,
} from './harness/slide';

// Zooms and pans of a slide with the real microscopy viewer and its real map,
// by real input. The viewer zooms by itself, with the wheel, a trackpad, two
// fingers and a box with Shift, next to the tools and the calls of the
// viewport. In 6.0.0-beta.33 a pan after such a zoom took the zoom back, which
// no test with a stand-in map showed.

type Point = [number, number];

const { Events, ViewportType } = Enums;
const {
  LengthTool,
  PanTool,
  StackScrollTool,
  synchronizers,
  SynchronizerManager,
  ToolGroupManager,
  ZoomTool,
  Enums: ToolEnums,
} = tools;
const { MouseBindings, KeyboardBindings } = ToolEnums;
const WIDTH = 480;
const HEIGHT = 400;
/** A point of the slide away from the centre, at each zoom that is used. */
const AT: Point = [300, 170];

let engine: RenderingEngine;
let element: HTMLDivElement;
let viewport: WSIViewport;
let group: ReturnType<typeof ToolGroupManager.createToolGroup>;

// One slide for all tests: the viewer takes about a second to open one.
beforeAll(async () => {
  await loadMicroscopyViewer();
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  [LengthTool, PanTool, StackScrollTool, ZoomTool].forEach((tool) =>
    tools.addTool(tool)
  );
  engine = new RenderingEngine('slides');
  registerSlide('slide', [25, 90, 160, 230]);
  element = makeElement(WIDTH, HEIGHT);
  group = ToolGroupManager.createToolGroup('slides');
  group.addTool(LengthTool.toolName);
  group.addTool(PanTool.toolName);
  group.addTool(StackScrollTool.toolName);
  group.addTool(ZoomTool.toolName);
  bindAsInOhif();
  viewport = await openSlide('pane', element);
}, 60000);

afterEach(async () => {
  tools.annotation.state.removeAllAnnotations();
  bindAsInOhif();
  Object.assign(element.style, {
    width: `${WIDTH}px`,
    height: `${HEIGHT}px`,
  });
  engine.resize(true, true);
  viewport.setViewFraming({ zoom: 1, pan: [0, 0], rotation: 0 });
  await atRest();
});

afterAll(() => {
  engine.destroy();
  tools.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  element.remove();
});

/** The bindings of the examples and of OHIF: no tool zooms on the wheel. */
function bindAsInOhif() {
  [LengthTool, PanTool, StackScrollTool, ZoomTool].forEach(({ toolName }) =>
    group.setToolPassive(toolName, { removeAllBindings: true })
  );
  bind(
    PanTool,
    { mouseButton: MouseBindings.Auxiliary },
    { numTouchPoints: 1 }
  );
  bind(ZoomTool, { mouseButton: MouseBindings.Secondary });
  bind(StackScrollTool, { mouseButton: MouseBindings.Wheel });
}

function makeElement(width: number, height: number) {
  const pane = document.createElement('div');

  pane.style.width = `${width}px`;
  pane.style.height = `${height}px`;
  document.body.appendChild(pane);

  return pane;
}

function bind(
  tool: { toolName: string },
  ...bindings: tools.Types.IToolBinding[]
) {
  group.setToolActive(tool.toolName, { bindings });
}

async function openSlide(viewportId: string, pane: HTMLDivElement) {
  engine.enableElement({
    viewportId,
    type: ViewportType.WHOLE_SLIDE,
    element: pane,
  });
  group.addViewport(viewportId, 'slides');

  const opened = engine.getViewport(viewportId) as unknown as WSIViewport;

  await opened.setDisplaySets({ displaySetId: 'slide' });
  await until(() => opened.viewportStatus === 'rendered');

  return opened;
}

/** Waits for the first frame of the browser at which this is true. */
async function until(isTrue: () => boolean) {
  const end = performance.now() + 5000;

  while (!isTrue()) {
    expect(performance.now(), `waits for ${isTrue}`).toBeLessThan(end);
    await new Promise(requestAnimationFrame);
  }
}

const zoomOf = (pane = viewport) => pane.getViewFraming({ zoom: true }).zoom;

/** Waits until the map has come to rest after a gesture that zooms. */
async function zoomed(act: () => unknown, pane = viewport) {
  const before = zoomOf(pane);

  await act();
  await until(() => Math.abs(zoomOf(pane) - before) > 1e-6);
  await atRest(pane);

  return zoomOf(pane) / before;
}

/** Waits until the map shows one view for some frames and does not move. */
async function atRest(pane = viewport) {
  const view = pane.getView() as unknown as {
    getAnimating(): boolean;
    getInteracting(): boolean;
  };
  let last: string;
  let same = 0;

  await until(() => {
    const now = JSON.stringify(pane.getViewState());

    same =
      now === last && !view.getAnimating() && !view.getInteracting()
        ? same + 1
        : 0;
    last = now;

    return same === 3;
  });
}

/** How far a point of the slide is from where it should show, in pixels. */
function distance(tissue: Types.Point3, [x, y]: Point) {
  const [left, top] = viewport.worldToCanvas(tissue);

  return Math.hypot(left - x, top - y);
}

/** Each way to zoom at a point of the slide, by about two times and more. */
const ZOOMS: Record<string, (pane: HTMLElement) => unknown> = {
  'the wheel': (pane) => wheel(pane, AT, -120, { times: 5 }),
  'the wheel with Ctrl': (pane) =>
    wheel(pane, AT, -120, { times: 5, keys: ['Control'] }),
  'two fingers up a trackpad': (pane) => wheel(pane, AT, -3.9, { times: 36 }),
  'a pinch on a trackpad': (pane) =>
    wheel(pane, AT, -3, { times: 24, pinch: true }),
  'a pinch on the screen': (pane) =>
    fingers(pane, [
      [
        [AT[0] - 30, AT[1]],
        [AT[0] - 80, AT[1]],
      ],
      [
        [AT[0] + 30, AT[1]],
        [AT[0] + 80, AT[1]],
      ],
    ]),
  'a box with Shift': (pane) =>
    drag(pane, [AT[0] - 80, AT[1] - 60], [AT[0] + 80, AT[1] + 60], {
      keys: ['Shift'],
    }),
  'the zoom tool': (pane) =>
    drag(pane, AT, [AT[0], AT[1] + 50], { button: 'right' }),
  setZoom: () => viewport.setZoom(viewport.getZoom() + 1.2, AT),
  setViewFraming: () => viewport.setViewFraming({ zoom: zoomOf() * 2.5 }),
};

/** Zooms that go to another point: the centre, and the middle of the box. */
const ZOOMS_ELSEWHERE = { setViewFraming: true, 'a box with Shift': true };

/** The camera events of the slide from now on. */
function recordMoves() {
  const before = viewport.getResolvedView().toICamera();
  const moves: Types.EventTypes.CameraModifiedEventDetail[] = [];

  element.addEventListener(Events.CAMERA_MODIFIED, (event) =>
    moves.push(
      (event as CustomEvent<Types.EventTypes.CameraModifiedEventDetail>).detail
    )
  );

  return {
    /** One event after the other, from the view before to the one now. */
    expectToTellOfTheView() {
      expect(moves.length).toBeGreaterThan(0);
      moves.forEach(({ previousCamera, cause }, index) => {
        expect(previousCamera).toEqual(moves[index - 1]?.camera ?? before);
        expect(cause).toBe('view');
      });
      expect(moves[moves.length - 1].camera).toEqual(
        viewport.getResolvedView().toICamera()
      );
    },
  };
}

/** Pans the slide in each way, and checks its zoom and its place each time. */
async function expectPansKeepTheZoom() {
  const zoom = zoomOf();
  const level = viewport.getZoom();
  const expectMoved = async (by: Point, act: () => unknown) => {
    const tissue = viewport.canvasToWorld(AT);

    await act();
    await atRest();
    expect(zoomOf()).toBeCloseTo(zoom, 6);
    expect(viewport.getZoom()).toBeCloseTo(level, 6);
    expect(distance(tissue, [AT[0] + by[0], AT[1] + by[1]])).toBeLessThan(1);
  };

  await expectMoved([24, 16], () =>
    drag(element, AT, [AT[0] + 24, AT[1] + 16], { button: 'middle' })
  );
  await expectMoved([-20, 12], () =>
    fingers(element, [[AT, [AT[0] - 20, AT[1] + 12]]])
  );
  await expectMoved([-10, -20], () => {
    const [x, y] = viewport.getPan();

    viewport.setPan([x - 10, y - 20]);
  });

  const centre = viewport.getViewState().centerIndex;

  // The box of the overview follows the mouse.
  const overview = element.querySelector('.ol-overviewmap-map');
  const { width, height } = overview.getBoundingClientRect();
  const [x, y] = [width / 2, height / 2];

  await drag(overview, [x, y], [x + 5, y + 4]);
  await atRest();
  expect(zoomOf()).toBeCloseTo(zoom, 6);
  expect(viewport.getViewState().centerIndex).not.toEqual(centre);
}

describe.runIf(server.browser === 'chromium')('a slide', () => {
  describe('keeps the zoom through each kind of pan', () => {
    test.each(Object.keys(ZOOMS))(
      'before and after a zoom with %s, which it tells of',
      async (name) => {
        const moves = recordMoves();

        expect(await zoomed(() => ZOOMS[name](element))).toBeGreaterThan(1.3);
        moves.expectToTellOfTheView();
        await expectPansKeepTheZoom();
        moves.expectToTellOfTheView();

        if (name in ZOOMS_ELSEWHERE) {
          return;
        }

        const tissue = viewport.canvasToWorld(AT);

        await zoomed(() => ZOOMS[name](element));
        // A finger moves some pixels before the map takes it for a pinch.
        expect(distance(tissue, AT)).toBeLessThan(3);
      }
    );

    test('on a turned slide', async () => {
      viewport.setViewFraming({ rotation: 30, zoom: 1.5 });
      await zoomed(() => ZOOMS['the wheel'](element));
      await expectPansKeepTheZoom();
      await zoomed(() => ZOOMS['a pinch on the screen'](element));
      await expectPansKeepTheZoom();
      expect(viewport.getRotation()).toBeCloseTo(30, 6);
    });

    test('in a viewport that got another size', async () => {
      element.style.width = '400px';
      element.style.height = '440px';
      engine.resize(true, true);
      await zoomed(() => ZOOMS['the wheel'](element));
      await expectPansKeepTheZoom();
    });

    test('while its tiles still load', async () => {
      // A viewer that has no tiles yet but those of the fit.
      await viewport.setDisplaySets({ displaySetId: 'slide' });
      await until(() => viewport.viewportStatus === 'rendered');

      const release = holdTiles();

      try {
        await zoomed(() => ZOOMS['the wheel'](element));
        expect(viewport.viewportStatus).toBe('needsRender');
        await expectPansKeepTheZoom();
        expect(viewport.viewportStatus).toBe('needsRender');
      } finally {
        release();
      }
      await until(() => viewport.viewportStatus === 'rendered');
    });

    test('with a pan that comes before the wheel zoom ends', async () => {
      await wheel(element, AT, -120, { times: 5 });
      await until(() => zoomOf() > 1.1);

      const zoom = zoomOf();

      await drag(element, AT, [AT[0] + 24, AT[1] + 16], { button: 'middle' });
      await atRest();
      expect(zoomOf()).toBeGreaterThanOrEqual(zoom);
    });

    test('in a linked viewport, which follows and leads', async () => {
      const pane = makeElement(WIDTH, HEIGHT);
      const other = await openSlide('other', pane);
      const link = synchronizers.createZoomPanSynchronizer('link');

      ['pane', 'other'].forEach((viewportId) =>
        link.add({ renderingEngineId: 'slides', viewportId })
      );

      // A synchronizer does not write a zoom or a pan that differs by less than
      // 1e-5 of it, as the last step of a wheel zoom can.
      const expectInStep = () => {
        const { zoom, pan } = viewport.getViewFraming();
        const framing = other.getViewFraming();

        expect(framing.zoom).toBeCloseTo(zoom, 4);
        expect(framing.pan[0]).toBeCloseTo(pan[0], 2);
        expect(framing.pan[1]).toBeCloseTo(pan[1], 2);
      };

      try {
        expect(await zoomed(() => ZOOMS['the wheel'](element))).toBeGreaterThan(
          1.4
        );
        expectInStep();
        await expectPansKeepTheZoom();
        expectInStep();
        // Into the window of the browser, over the first one.
        Object.assign(pane.style, { position: 'fixed', left: '0', top: '0' });
        await zoomed(() => ZOOMS['a pinch on a trackpad'](pane), other);
        await atRest();
        expectInStep();

        const events = recordEvents(element, [Events.CAMERA_MODIFIED]);

        other.resetViewState();
        await atRest();
        expect(zoomOf()).toBeCloseTo(1, 4);
        expectInStep();
        expect(events.count(Events.CAMERA_MODIFIED)).toBe(1);
      } finally {
        SynchronizerManager.destroySynchronizer('link');
        engine.disableElement('other');
        pane.remove();
      }
    });
  });

  describe('does one thing for one gesture', () => {
    test('the zoom tool on the wheel zooms, and the viewer does not', async () => {
      group.setToolPassive(StackScrollTool.toolName, {
        removeAllBindings: true,
      });
      bind(ZoomTool, { mouseButton: MouseBindings.Wheel });

      const step = 1 / (1 - (5 * 5) / HEIGHT);

      expect(
        await zoomed(() => wheel(element, AT, -120, { times: 1 }))
      ).toBeCloseTo(step, 6);
      // The viewer starts its own zoom 80 ms after the wheel.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(zoomOf()).toBeCloseTo(step, 6);
    });

    test('the zoom tool on two fingers zooms by their distance, about their middle', async () => {
      bind(ZoomTool, { numTouchPoints: 2 });
      viewport.setViewFraming({ zoom: 2 });

      const tissue = viewport.canvasToWorld(AT);

      expect(
        await zoomed(() => ZOOMS['a pinch on the screen'](element))
      ).toBeCloseTo(160 / 60, 2);
      expect(distance(tissue, AT)).toBeLessThan(1);
      expect(viewport.getRotation()).toBeCloseTo(0, 6);
    });

    test('a length with Shift draws and does not zoom, and Shift on it moves it', async () => {
      bind(LengthTool, {
        mouseButton: MouseBindings.Primary,
        modifierKey: KeyboardBindings.Shift,
      });
      await drag(element, [150, 100], [250, 100], { keys: ['Shift'] });
      await atRest();

      const [length] = tools.annotation.state.getAllAnnotations();
      const [start] = length.data.handles.points;

      expect(zoomOf()).toBeCloseTo(1, 6);
      expect(distance(start, [150, 100])).toBeLessThan(1);

      group.setToolPassive(LengthTool.toolName, { removeAllBindings: true });
      await drag(element, [200, 100], [200, 180], { keys: ['Shift'] });
      await atRest();
      expect(zoomOf()).toBeCloseTo(1, 6);
      expect(distance(length.data.handles.points[0], [150, 180])).toBeLessThan(
        2
      );
    });

    test('the wheel does not scroll the page', async () => {
      const { minHeight } = document.body.style;

      document.body.style.minHeight = '3000px';
      try {
        await zoomed(() => ZOOMS['the wheel'](element));
        expect(window.scrollY).toBe(0);
      } finally {
        document.body.style.minHeight = minHeight;
      }
    });
  });

  test('stays on the whole slide after a reset that comes before the wheel zoom ends', async () => {
    // One event, so that no second zoom starts after the reset.
    await wheel(element, AT, -300);
    await until(() => zoomOf() > 1.1);
    viewport.resetViewState();
    await atRest();
    expect(zoomOf()).toBeCloseTo(1, 6);
    expect(Math.hypot(...viewport.getPan())).toBeLessThan(1);
  });

  test('fires one resize for another size, and none for a frame that shows the same', async () => {
    const events = recordEvents(element, [Events.CAMERA_MODIFIED]);

    element.style.width = '400px';
    engine.resize(true, true);
    await atRest();
    expect(events.events).toEqual([
      {
        type: Events.CAMERA_MODIFIED,
        detail: expect.objectContaining({ cause: 'resize' }),
      },
    ]);
  });
});

/** Holds the tiles that are asked for from now on, until the given call. */
function holdTiles() {
  const { webClient } = (
    displaySetRegistry.get('slide') as unknown as {
      options: { webClient: Record<string, (args: unknown) => unknown> };
    }
  ).options;
  const retrieve = webClient.retrieveInstanceFrames;
  let release: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  webClient.retrieveInstanceFrames = (args) => held.then(() => retrieve(args));

  return () => {
    webClient.retrieveInstanceFrames = retrieve;
    release();
  };
}
