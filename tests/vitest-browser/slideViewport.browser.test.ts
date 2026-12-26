import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  RenderingEngine,
  type PlanarViewport,
  type WSIViewport,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import { mouseDrag, registerHeldImageStack } from './harness';
import { readScreen } from './harness/screenPixels';
import {
  importMicroscopyViewer,
  loadMicroscopyViewer,
  registerSlide,
} from './harness/slide';
import { wait } from './harness/wait';

// Slides in the real microscopy viewer: what the screen shows over them, their
// window, and a view that is saved and set again.

const { Events, ViewportType } = Enums;
const { LengthTool, ToolGroupManager, Enums: ToolEnums } = tools;
const GREYS = [25, 90, 160, 230] as [number, number, number, number];
const WIDTH = 320;
const HEIGHT = 240;

let engine: RenderingEngine;
let elements: HTMLDivElement[];

beforeAll(loadMicroscopyViewer, 60000);

beforeEach(() => {
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  tools.addTool(LengthTool);
  engine = new RenderingEngine('slides');
  elements = [];
});

afterEach(() => {
  engine.destroy();
  tools.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
});

function makeElement() {
  const element = document.createElement('div');

  element.style.width = `${WIDTH}px`;
  element.style.height = `${HEIGHT}px`;
  document.body.appendChild(element);
  elements.push(element);

  return element;
}

async function openSlide(
  viewportId: string,
  options?: Parameters<WSIViewport['setDisplaySets']>[0]['options'],
  element = makeElement()
) {
  engine.enableElement({
    viewportId,
    type: ViewportType.WHOLE_SLIDE,
    element,
  });

  const viewport = engine.getViewport(viewportId) as unknown as WSIViewport;

  await viewport.setDisplaySets({ displaySetId: 'slide', options });
  // The viewer starts its decoders and fades the tiles in: 0.7 to 1.2 s.
  await expect
    .poll(() => viewport.viewportStatus, { timeout: 10000 })
    .toBe('rendered');
  await wait(50);

  return viewport;
}

describe('the drawing layer', () => {
  /** Draws a length with the mouse and gives the colours along it. */
  async function drawnLine(viewport: WSIViewport) {
    const group = ToolGroupManager.createToolGroup('slides');

    group.addTool(LengthTool.toolName);
    group.setToolActive(LengthTool.toolName, {
      bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
    });
    group.addViewport(viewport.id, 'slides');
    mouseDrag(viewport.element, [100, 60], [100, 180], { steps: 4 });
    await wait(100);

    const at = await readScreen(viewport.element);

    // The line is one pixel wide, between two pixels of the screen.
    const on = [99, 100, 101]
      .map((x) => at(x, 120))
      .sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];

    return { on, beside: at(110, 120) };
  }

  test('a line that the mouse draws on a slide shows over the slide', async () => {
    registerSlide('slide', [90, 90, 90, 90]);

    const { on, beside } = await drawnLine(await openSlide('pane'));

    expect(tools.annotation.state.getAllAnnotations()).toHaveLength(1);
    expect(beside).toEqual([90, 90, 90]);
    expect(on[1] - on[0]).toBeGreaterThan(60);
  });

  test('it also shows in a pane that showed images before', async () => {
    const stack = registerHeldImageStack({ name: 'ct', value: () => 200 });
    const element = makeElement();

    registerSlide('slide', [90, 90, 90, 90]);
    displaySetRegistry.add('ct', { imageIds: stack.imageIds });
    engine.enableElement({
      viewportId: 'pane',
      type: ViewportType.PLANAR,
      element,
    });
    await (
      engine.getViewport('pane') as unknown as PlanarViewport
    ).setDisplaySets({ displaySetId: 'ct' });
    engine.disableElement('pane');

    const { on, beside } = await drawnLine(
      await openSlide('pane', undefined, element)
    );

    stack.unregister();
    expect(beside).toEqual([90, 90, 90]);
    expect(on[1] - on[0]).toBeGreaterThan(60);
  });

  test('a second slide goes over the first and under the drawings', async () => {
    registerSlide('slide', [90, 90, 90, 90]);
    registerSlide('second', [160, 160, 160, 160]);

    const viewport = await openSlide('pane');

    await viewport.addDisplaySet('second');
    await expect
      .poll(async () => (await readScreen(viewport.element))(110, 120), {
        timeout: 10000,
      })
      .toEqual([160, 160, 160]);

    const { on, beside } = await drawnLine(viewport);

    expect(beside).toEqual([160, 160, 160]);
    expect(on[1] - on[0]).toBeGreaterThan(60);
  });

  test('closing a slide whose viewer holds an svg takes the drawing layer away', async () => {
    registerSlide('slide', GREYS);

    const { element } = await openSlide('pane');

    element
      .querySelector('.ol-viewport')
      .appendChild(
        document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      );
    expect(element.querySelectorAll('.svg-layer')).toHaveLength(1);
    engine.disableElement('pane');
    expect(element.querySelectorAll('.svg-layer')).toHaveLength(0);
  });
});

describe('the overview', () => {
  test('keeps its events from the tools of the slide', async () => {
    registerSlide('slide', GREYS);

    const { element, id } = await openSlide('pane');
    const overview = element.querySelector<HTMLElement>('.ol-overviewmap-map');
    const group = ToolGroupManager.createToolGroup('slides');
    const reached: string[] = [];

    group.addTool(LengthTool.toolName);
    group.setToolActive(LengthTool.toolName, {
      bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
    });
    group.addViewport(id, 'slides');

    mouseDrag(overview, [6, 6], [40, 40], { steps: 4 });
    expect(tools.annotation.state.getAllAnnotations()).toHaveLength(0);

    for (const type of [
      'pointerdown',
      'mousedown',
      'touchstart',
      'dblclick',
      'wheel',
    ]) {
      element.addEventListener(type, () => reached.push(type));
      overview.dispatchEvent(new Event(type, { bubbles: true }));
    }
    expect(reached).toEqual([]);

    mouseDrag(element, [200, 60], [280, 160], { steps: 4 });
    expect(tools.annotation.state.getAllAnnotations()).toHaveLength(1);
  });
});

describe('the window', () => {
  /** The four greys of the tiles, on the screen. */
  async function greysOnScreen(element: HTMLElement) {
    await wait(100);

    const at = await readScreen(element);
    const counts = new Map<number, number>();

    for (let x = 60; x < 260; x += 2) {
      for (let y = 50; y < 190; y += 2) {
        const [red, green, blue] = at(x, y);

        if (red === green && green === blue) {
          counts.set(red, (counts.get(red) ?? 0) + 1);
        }
      }
    }

    // The edges of the bands have few pixels of the greys between.
    return [...counts.keys()]
      .filter((grey) => counts.get(grey) > 300)
      .sort((a, b) => a - b);
  }

  /** The greys, each up to one level of rounding. */
  function expectGreys(actual: number[], expected: number[]) {
    expect(actual).toHaveLength(expected.length);
    expected.forEach((grey, index) =>
      expect(Math.abs(actual[index] - grey)).toBeLessThanOrEqual(1)
    );
  }

  beforeEach(() => registerSlide('slide', GREYS));

  test('a narrower window gives more contrast, and the full one the greys of the file', async () => {
    const viewport = await openSlide('pane');

    expectGreys(await greysOnScreen(viewport.element), GREYS);
    viewport.setDisplaySetAppearance('slide', {
      voiRange: { lower: 50, upper: 200 },
    });
    expectGreys(await greysOnScreen(viewport.element), [0, 68, 187, 255]);
    viewport.setDisplaySetAppearance('slide', {
      voiRange: { lower: 100, upper: 150 },
    });
    expectGreys(await greysOnScreen(viewport.element), [0, 255]);
  });

  test('a window of the mount shows from the first draw', async () => {
    const viewport = await openSlide('pane', {
      appearance: { voiRange: { lower: 50, upper: 200 } },
    });

    expectGreys(await greysOnScreen(viewport.element), [0, 68, 187, 255]);
  });

  test('a window that is not two finite numbers changes nothing', async () => {
    const viewport = await openSlide('pane');

    viewport.setDisplaySetAppearance('slide', {
      voiRange: { lower: 50, upper: 200 },
    });
    viewport.setDisplaySetAppearance('slide', {
      voiRange: { lower: NaN, upper: 150 },
    });
    expectGreys(await greysOnScreen(viewport.element), [0, 68, 187, 255]);
  });
});

describe('a saved view', () => {
  const VIEWS = [
    { rotation: 90, zoom: 3, pan: [40, 10] },
    { rotation: 180, zoom: 2, pan: [20, 0] },
    { rotation: 35, zoom: 3, pan: [-30, 25] },
    { rotation: -120, zoom: 4, pan: [15, -35] },
    { rotation: 88, zoom: 3, pan: [40, 10] },
  ] as const;

  const centreOf = (viewport: WSIViewport) =>
    viewport.canvasToWorld([WIDTH / 2, HEIGHT / 2]);

  function expectView(viewport: WSIViewport, view: (typeof VIEWS)[number]) {
    const framing = viewport.getViewFraming();

    expect(framing.rotation).toBeCloseTo(view.rotation, 6);
    expect(framing.zoom).toBeCloseTo(view.zoom, 6);
    expect(framing.pan[0]).toBeCloseTo(view.pan[0], 1);
    expect(framing.pan[1]).toBeCloseTo(view.pan[1], 1);
  }

  test.each([
    ['whose rows run to the right', [1, 0, 0, 0, 1, 0]],
    ['with the usual orientation', [0, -1, 0, -1, 0, 0]],
  ])(
    'of a turned and panned slide %s comes back at the same place',
    async (_, orientation) => {
      registerSlide('slide', GREYS, orientation);

      const first = await openSlide('first');
      const second = await openSlide('second');

      for (const view of VIEWS) {
        first.setViewFraming({ zoom: view.zoom });
        first.setViewFraming({ rotation: view.rotation });
        first.setViewFraming({ pan: [...view.pan] });
        expectView(first, view);

        const saved = first.getViewFraming();
        const { rotation, zoom, worldPan } = saved;
        const centre = centreOf(first);
        const expectSamePlace = (viewport: WSIViewport) =>
          centreOf(viewport).forEach((value, axis) =>
            expect(value).toBeCloseTo(centre[axis], 5)
          );

        second.resetViewState();
        second.setViewFraming({ zoom: 1, pan: [0, 0] });
        second.setViewFraming(saved);
        expectView(second, view);
        expectSamePlace(second);

        second.resetViewState();
        second.setViewFraming({ rotation, zoom, worldPan });
        expectSamePlace(second);

        first.resetViewState();
        first.setViewFraming(saved);
        expectView(first, view);
        expectSamePlace(first);
      }
    }
  );

  test('a turn keeps the zoom and the slide point at the centre', async () => {
    registerSlide('slide', GREYS);

    const viewport = await openSlide('pane');
    const cameras: unknown[] = [];

    viewport.setViewFraming({ zoom: 3, pan: [30, -20] });

    const centre = centreOf(viewport);

    viewport.element.addEventListener(Events.CAMERA_MODIFIED, (event) =>
      cameras.push(event)
    );

    for (const rotation of [35, 90, 200, 0]) {
      viewport.setViewFraming({ rotation });
      expect(viewport.getViewFraming().zoom).toBeCloseTo(3, 6);
      centreOf(viewport).forEach((value, axis) =>
        expect(value).toBeCloseTo(centre[axis], 5)
      );
    }

    expect(cameras).toHaveLength(4);
  });
});
