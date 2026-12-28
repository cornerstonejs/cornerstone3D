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
import { drag, fingers, wheel } from './harness/browserInput';
import {
  importMicroscopyViewer,
  loadMicroscopyViewer,
  registerSlide,
} from './harness/slide';

// A zoom into a slide ends where one of its pixels is 32 CSS pixels wide, with
// each gesture of the real microscopy viewer, each tool and each call. There
// the point under the pointer stays, and a pan keeps the zoom: the pan is
// measured from the centre of the slide, so a zoom that is off by one per cent
// would take the view many screens away.

type Point = [number, number];

const { ViewportType } = Enums;
const {
  PanTool,
  StackScrollTool,
  synchronizers,
  SynchronizerManager,
  ToolGroupManager,
  ZoomTool,
  Enums: ToolEnums,
} = tools;
const { MouseBindings } = ToolEnums;
const WIDTH = 480;
const HEIGHT = 400;
const AT: Point = [380, 90];
const LIMIT = 32;

let engine: RenderingEngine;
let element: HTMLDivElement;
let viewport: WSIViewport;
let group: ReturnType<typeof ToolGroupManager.createToolGroup>;

beforeAll(async () => {
  await loadMicroscopyViewer();
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  [PanTool, StackScrollTool, ZoomTool].forEach((tool) => tools.addTool(tool));
  engine = new RenderingEngine('slides');
  registerSlide('slide', [25, 90, 160, 230]);
  // Half the pixels, so half the zoom against the fit until the limit.
  registerSlide('small', [25, 90, 160, 230], {
    images: [{ columns: 1024, rows: 1024 }],
  });
  registerSlide('tiny', [25, 90, 160, 230], {
    images: [{ columns: 12, rows: 10 }],
    size: [1.2, 1],
  });
  element = makeElement();
  group = ToolGroupManager.createToolGroup('slides');
  [PanTool, StackScrollTool, ZoomTool].forEach(({ toolName }) =>
    group.addTool(toolName)
  );
  group.setToolActive(PanTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Auxiliary }, { numTouchPoints: 1 }],
  });
  group.setToolActive(ZoomTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Secondary }],
  });
  group.setToolActive(StackScrollTool.toolName, {
    bindings: [{ mouseButton: MouseBindings.Wheel }],
  });
  viewport = await openSlide('pane', element);
}, 60000);

afterEach(async () => {
  resizeTo(WIDTH, HEIGHT);
  viewport.resetViewState();
  await atRest();
});

afterAll(() => {
  engine.destroy();
  tools.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  element.remove();
});

function makeElement() {
  const pane = document.createElement('div');

  pane.style.width = `${WIDTH}px`;
  pane.style.height = `${HEIGHT}px`;
  document.body.appendChild(pane);

  return pane;
}

function resizeTo(width: number, height: number) {
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  engine.resize(true, true);
}

async function openSlide(
  viewportId: string,
  pane: HTMLDivElement,
  displaySetId = 'slide'
) {
  engine.enableElement({
    viewportId,
    type: ViewportType.WHOLE_SLIDE,
    element: pane,
  });
  group.addViewport(viewportId, 'slides');

  const opened = engine.getViewport(viewportId) as unknown as WSIViewport;

  await opened.setDisplaySets({ displaySetId });

  return opened;
}

/** Waits for the first frame of the browser at which this is true. */
async function until(isTrue: () => boolean) {
  const end = performance.now() + 10000;

  while (!isTrue()) {
    expect(performance.now(), `waits for ${isTrue}`).toBeLessThan(end);
    await new Promise(requestAnimationFrame);
  }
}

/**
 * Waits until the map shows one view for some frames and does not move. The
 * viewer starts the zoom of a wheel from a timer of 80 ms: one that is set here
 * runs after it, however late the two are.
 */
async function atRest(pane = viewport) {
  await new Promise((resolve) => setTimeout(resolve, 90));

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

/** How many pixels of the screen one pixel of the slide takes. */
const pixels = (pane = viewport) => 1 / pane.getView().getResolution();

const zoomOf = (pane = viewport) => pane.getViewFraming({ zoom: true }).zoom;

function distance(tissue: Types.Point3, [x, y]: Point) {
  const [left, top] = viewport.worldToCanvas(tissue);

  return Math.hypot(left - x, top - y);
}

/** The most pixels for one that the map shows from now on. */
function watchZoom() {
  const view = viewport.getView() as unknown as {
    on(name: string, listener: () => void): void;
    un(name: string, listener: () => void): void;
  };
  let most = 0;
  const listener = () => {
    most = Math.max(most, pixels());
  };

  view.on('change:resolution', listener);

  return () => {
    view.un('change:resolution', listener);

    return most;
  };
}

const spread = (by: number): [Point, Point][] => [
  [
    [AT[0] - 30, AT[1]],
    [AT[0] - 30 - by, AT[1]],
  ],
  [
    [AT[0] + 30, AT[1]],
    [AT[0] + 30 + by, AT[1]],
  ],
];

/** Zooms past the limit from close to it, each about the point `AT`. */
const ZOOMS: Record<string, () => unknown> = {
  'the wheel': () => wheel(element, AT, -120, { times: 5 }),
  'two fingers up a trackpad': () => wheel(element, AT, -3.9, { times: 40 }),
  'a pinch on a trackpad': () =>
    wheel(element, AT, -3, { times: 24, pinch: true }),
  'a pinch on the screen': () => fingers(element, spread(60), 8),
  'the zoom tool': () =>
    drag(element, AT, [AT[0], AT[1] + 70], { button: 'right' }),
  setZoom: () => viewport.setZoom(viewport.getZoom() + 5, AT),
  setViewFraming: () =>
    viewport.setViewFraming({ zoom: 1e5 }, { anchorCanvas: AT }),
};

describe.runIf(server.browser === 'chromium')(
  'the zoom into a slide ends at 32 pixels of the screen for one of its own',
  () => {
    test.each(Object.keys(ZOOMS))('with %s', async (name) => {
      viewport.setViewFraming({ zoom: 140, pan: [-50, 40], rotation: 20 });
      await atRest();

      const tissue = viewport.canvasToWorld(AT);
      const mostSeen = watchZoom();

      await ZOOMS[name]();
      await until(() => pixels() > LIMIT - 1e-6);
      await atRest();
      expect(pixels()).toBeCloseTo(LIMIT, 6);
      // Also not for a moment, which would move the point and spring back.
      expect(mostSeen()).toBeLessThan(LIMIT + 1e-6);
      // A finger moves some pixels before the map takes it for a pinch.
      expect(distance(tissue, AT)).toBeLessThan(3);

      // Again, from the limit: nothing moves.
      const view = viewport.getViewState();

      await ZOOMS[name]();
      await atRest();
      expect(pixels()).toBeCloseTo(LIMIT, 6);
      viewport
        .getViewState()
        .centerIndex.forEach((value, axis) =>
          expect(value).toBeCloseTo(view.centerIndex[axis], 1)
        );
    });

    test.each(Object.keys(ZOOMS))(
      'and a pan right after %s keeps the zoom and the place',
      async (name) => {
        viewport.setViewFraming({ zoom: 140, pan: [-50, 40] });
        await atRest();
        await ZOOMS[name]();
        // No wait for the end of the zoom: the pan starts in it.
        await until(() => pixels() > LIMIT - 1e-6);

        const tissue = viewport.canvasToWorld(AT);

        await drag(element, AT, [AT[0] - 60, AT[1] + 45], { button: 'middle' });
        await atRest();
        expect(pixels()).toBeCloseTo(LIMIT, 6);
        expect(distance(tissue, [AT[0] - 60, AT[1] + 45])).toBeLessThan(1);
      }
    );

    test('with a box, which it goes to the middle of', async () => {
      viewport.setViewFraming({ zoom: 60, pan: [-50, 40] });
      await atRest();

      const tissue = viewport.canvasToWorld(AT);

      await drag(element, [AT[0] - 40, AT[1] - 30], [AT[0] + 40, AT[1] + 30], {
        keys: ['Shift'],
      });
      await until(() => pixels() > LIMIT - 1e-6);
      await atRest();
      expect(pixels()).toBeCloseTo(LIMIT, 6);
      expect(distance(tissue, [WIDTH / 2, HEIGHT / 2])).toBeLessThan(2);
    });

    test('and the wheel zooms out again at once', async () => {
      viewport.setZoom(60, AT);
      await atRest();

      const tissue = viewport.canvasToWorld(AT);

      await wheel(element, AT, 120);
      await until(() => pixels() < LIMIT * 0.95);
      await atRest();
      expect(distance(tissue, AT)).toBeLessThan(1);
    });

    // About the middle of the viewport too, where no movement of the map
    // follows the gesture.
    test.each<[string, Point]>([
      ['beside', AT],
      ['at', [WIDTH / 2, HEIGHT / 2]],
    ])(
      'and out, no pinch %s the middle goes past the whole slide, now or in another size',
      async (_, [x, y]) => {
        const pinches = [
          () => wheel(element, [x, y], 3, { times: 30, pinch: true }),
          () =>
            fingers(element, [
              [
                [x - 90, y],
                [x - 30, y],
              ],
              [
                [x + 90, y],
                [x + 30, y],
              ],
            ]),
        ];

        for (const pinch of pinches) {
          viewport.setViewFraming({ zoom: 1.2 });
          await atRest();
          await pinch();
          await until(() => zoomOf() < 1 + 1e-6);
          await atRest();
          expect(zoomOf()).toBeCloseTo(1, 6);

          // The tissue keeps its size on the screen in a smaller viewport.
          const size = pixels();

          resizeTo(WIDTH / 2, HEIGHT / 2);
          await atRest();
          expect(pixels()).toBeCloseTo(size, 6);
          resizeTo(WIDTH, HEIGHT);
        }
      }
    );

    test('in linked viewports, each at its own limit and over the same place', async () => {
      const pane = makeElement();
      const other = await openSlide('other', pane, 'small');
      const link = synchronizers.createZoomPanSynchronizer('link');

      ['pane', 'other'].forEach((viewportId) =>
        link.add({ renderingEngineId: 'slides', viewportId })
      );

      try {
        const most = zoomOf() * (LIMIT / pixels());

        // The slide of fewer pixels stops first.
        viewport.setViewFraming({ zoom: most * 0.8, pan: [12, -9] });
        await atRest();
        await atRest(other);
        expect(zoomOf()).toBeCloseTo(most * 0.8, 3);
        expect(pixels(other)).toBeCloseTo(LIMIT, 6);

        const centreOf = (at: WSIViewport) =>
          at.canvasToWorld([WIDTH / 2, HEIGHT / 2]);
        // Both slides are 1 by 1 mm. The pixels of the two are not of one size,
        // so the same place is good to one of the larger ones.
        const expectSamePlace = () =>
          [0, 1].forEach((axis) =>
            expect(
              Math.abs(centreOf(other)[axis] - centreOf(viewport)[axis])
            ).toBeLessThan(1 / 1024)
          );

        expectSamePlace();

        const before = viewport.getViewState();

        // A pan of the first one moves the other one, and nothing comes back.
        const [x, y] = viewport.getPan();

        viewport.setPan([x + 200, y + 100]);
        await atRest();
        await atRest(other);
        expect(zoomOf()).toBeCloseTo(most * 0.8, 3);
        expect(viewport.getViewState().centerIndex).not.toEqual(
          before.centerIndex
        );
        expectSamePlace();
      } finally {
        SynchronizerManager.destroySynchronizer('link');
        engine.disableElement('other');
        pane.remove();
      }
    });
  }
);

describe('a slide with fewer pixels than the limit needs to fill the viewport', () => {
  afterEach(async () => {
    await viewport.setDisplaySets({ displaySetId: 'slide' });
  });

  test('opens on the whole slide and stays there', async () => {
    await viewport.setDisplaySets({ displaySetId: 'tiny' });
    await until(() => viewport.viewportStatus === 'rendered');

    // The viewer shows its 12 columns upright, 400 pixels high.
    expect(pixels()).toBeCloseTo(400 / 12, 6);
    expect(zoomOf()).toBeCloseTo(1, 6);

    const { centerIndex } = viewport.getViewState();
    const expectInPlace = () =>
      viewport
        .getViewState()
        .centerIndex.forEach((value, axis) =>
          expect(value).toBeCloseTo(centerIndex[axis], 6)
        );

    viewport.setViewFraming({ zoom: 4 }, { anchorCanvas: AT });
    viewport.setPan([30, 0]);
    await wheel(element, AT, -120, { times: 3 });
    await atRest();
    expect(pixels()).toBeCloseTo(400 / 12, 6);
    expectInPlace();

    viewport.setViewFraming({ rotation: 45 });
    viewport.resetViewState();
    expect(pixels()).toBeCloseTo(400 / 12, 6);
    expectInPlace();
  });

  test('has the limit in a viewport that is smaller', async () => {
    resizeTo(120, 100);
    await viewport.setDisplaySets({ displaySetId: 'tiny' });
    expect(pixels()).toBeCloseTo(100 / 12, 6);
    viewport.setViewFraming({ zoom: 50 });
    expect(pixels()).toBeCloseTo(LIMIT, 6);
  });
});

test('a view from before that is further in opens at the limit', async () => {
  const stored = { centerIndex: [700, -1300] as Point, resolution: 1e-4 };
  const opened = viewport.setDisplaySets({ displaySetId: 'slide' });

  viewport.setViewState(stored);
  await opened;
  expect(pixels()).toBeCloseTo(LIMIT, 6);
  expect(viewport.getViewState().centerIndex).toEqual(stored.centerIndex);
});
