import { afterAll, beforeAll, describe, expect, test } from 'vitest';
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

// A walk of steps in random order over a slide in the real microscopy viewer:
// zooms, pans, turns, resets, other sizes and other slides, by hand and by
// call. After each step the viewport is compared with the map, which has its own
// way from a pixel of the screen to a pixel of the slide. A seed gives the same
// walk again.

type Point = [number, number];
type MapView = {
  getAnimating(): boolean;
  getCenter(): Point;
  getConstrainedCenter(center: Point, resolution?: number): Point;
  getInteracting(): boolean;
  getResolution(): number;
  getRotation(): number;
};

const { Events, ViewportType } = Enums;
const { PanTool, ToolGroupManager, ZoomTool, Enums: ToolEnums } = tools;
const SEEDS = [1, 2];
const STEPS = 30;
const LIMIT = 32;
/** The slides of the walk, each 1 mm wide, by their columns and rows. */
const SLIDES: Record<string, Point> = {
  slide: [2048, 2048],
  wide: [1536, 768],
  tiny: [12, 10],
};

let engine: RenderingEngine;
let element: HTMLDivElement;
let viewport: WSIViewport;
let told: Types.ICamera | undefined;

beforeAll(async () => {
  await loadMicroscopyViewer();
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  [PanTool, ZoomTool].forEach((tool) => tools.addTool(tool));
  Object.entries(SLIDES).forEach(([name, [columns, rows]]) =>
    registerSlide(name, [25, 90, 160, 230], {
      images: [{ columns, rows }],
      size: [1, rows / columns],
    })
  );
  engine = new RenderingEngine('slides');
  element = document.createElement('div');
  document.body.appendChild(element);
  resizeTo([480, 400]);
  engine.enableElement({
    viewportId: 'pane',
    type: ViewportType.WHOLE_SLIDE,
    element,
  });

  const group = ToolGroupManager.createToolGroup('slides');

  [PanTool, ZoomTool].forEach(({ toolName }) => group.addTool(toolName));
  group.setToolActive(PanTool.toolName, {
    bindings: [
      { mouseButton: ToolEnums.MouseBindings.Auxiliary },
      { numTouchPoints: 1 },
    ],
  });
  group.setToolActive(ZoomTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Secondary }],
  });
  group.addViewport('pane', 'slides');
  viewport = engine.getViewport('pane') as unknown as WSIViewport;
  element.addEventListener(Events.CAMERA_MODIFIED, (event) => {
    told = (event as CustomEvent<Types.EventTypes.CameraModifiedEventDetail>)
      .detail.camera;
  });
}, 60000);

afterAll(() => {
  engine.destroy();
  tools.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  element.remove();
});

function resizeTo([width, height]: Point) {
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
}

/** Numbers from 0 to 1 that a seed gives again (mulberry32). */
function randomOf(seed: number) {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;

    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);

    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const mapView = () => viewport.getView() as unknown as MapView;

/**
 * Waits until the map shows one view for some frames and does not move. The
 * viewer starts the zoom of a wheel from a timer of 80 ms: one that is set here
 * runs after it, however late the two are.
 */
async function atRest() {
  await new Promise((resolve) => setTimeout(resolve, 90));

  const end = performance.now() + 10000;
  let last: string;

  for (let same = 0; same < 3; ) {
    expect(performance.now(), 'waits for the map').toBeLessThan(end);
    await new Promise(requestAnimationFrame);

    const view = mapView();
    const now = JSON.stringify([view.getCenter(), view.getResolution()]);

    same =
      now === last && !view.getAnimating() && !view.getInteracting()
        ? same + 1
        : 0;
    last = now;
  }
}

/** The pixel of the slide at a pixel of the screen, as the map has it. */
function pixelOnMap(point: Point): Point {
  const { map } = window as unknown as {
    map: { getCoordinateFromPixel(pixel: Point): Point };
  };
  const [x, y] = map.getCoordinateFromPixel(point);

  return [x, -y];
}

describe.runIf(server.browser === 'chromium')('a walk over slides', () => {
  test.each(SEEDS)('with the seed %d', { timeout: 60000 }, async (seed) => {
    const random = randomOf(seed);
    const between = (low: number, high: number) =>
      low + random() * (high - low);
    const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
    let shown = 'slide';
    let size: Point = [480, 400];
    let slideTurn = 0;
    const walked: string[] = [];

    /** A point on the slide, which is not on the overview or the scale. */
    const anywhere = (): Point => {
      const point: Point = [
        Math.round(between(40, size[0] - 40)),
        Math.round(between(40, size[1] - 40)),
      ];
      const { left, top } = element.getBoundingClientRect();
      const under = document.elementFromPoint(left + point[0], top + point[1]);

      return under?.closest('.ol-control, .ol-scale-line') ? anywhere() : point;
    };
    const pixels = () => 1 / mapView().getResolution();
    /** How many pixels of the screen one of the slide takes at the fit. */
    const pixelsAtFit = () => {
      const [columns, rows] = SLIDES[shown];
      const [cos, sin] = [Math.cos(slideTurn), Math.sin(slideTurn)].map(
        Math.abs
      );

      return Math.min(
        size[0] / (columns * cos + rows * sin),
        size[1] / (columns * sin + rows * cos)
      );
    };

    const expectWholeSlide = () => {
      const { zoom, pan, rotation } = viewport.getViewFraming();

      expect(pixels(), walked.join(', ')).toBeCloseTo(pixelsAtFit(), 6);
      expect(zoom).toBeCloseTo(1, 6);
      expect(rotation).toBeCloseTo(0, 6);
      // The centre of the slide, up to one pixel of the slide.
      expect(Math.hypot(...pan)).toBeLessThan(1.5 * pixelsAtFit());
    };
    const open = async (name: string) => {
      shown = name;
      await viewport.setDisplaySets({ displaySetId: name });
      slideTurn = mapView().getRotation();
      expectWholeSlide();
      // The view that a slide opens with is no movement, so no event tells it.
      told = viewport.getResolvedView().toICamera();
    };

    /** A pan keeps the zoom, and moves the slide by it inside its edges. */
    const pan = async (act: (by: Point) => unknown) => {
      // The browser tells of a finger once it has moved by about 15 pixels.
      const [length, angle] = [between(20, 45), between(0, 2 * Math.PI)];
      const by: Point = [
        Math.round(length * Math.cos(angle)),
        Math.round(length * Math.sin(angle)),
      ];
      const view = mapView();
      const [resolution, turn] = [view.getResolution(), view.getRotation()];
      const [x, y] = view.getCenter();
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const centre: Point = [
        x - (cos * by[0] + sin * by[1]) * resolution,
        y + (-sin * by[0] + cos * by[1]) * resolution,
      ];
      const allowed = view.getConstrainedCenter(centre);

      await act(by);
      await atRest();
      expect(mapView().getResolution(), walked.join(', ')).toBeCloseTo(
        resolution,
        9
      );
      expect(mapView().getRotation()).toBeCloseTo(turn, 9);

      if (Math.hypot(allowed[0] - centre[0], allowed[1] - centre[1]) < 1e-6) {
        const [left, top] = mapView().getCenter();
        const off = Math.hypot(left - centre[0], top - centre[1]) / resolution;

        expect(off, walked.join(', ')).toBeLessThan(1);
      }
    };

    /** A zoom at a point keeps the tissue under it, inside the edges. */
    const zoom = async (act: (at: Point) => unknown) => {
      const at = anywhere();
      const view = mapView();
      const fills = () => {
        const [columns, rows] = SLIDES[shown];
        const turn = view.getRotation();
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)].map(Math.abs);

        return (
          size[0] * cos + size[1] * sin < columns * pixels() &&
          size[0] * sin + size[1] * cos < rows * pixels()
        );
      };
      const filled = fills();
      const before = pixels();
      const tissue = viewport.canvasToWorld(at);

      await act(at);
      await atRest();

      if (filled && pixels() > before) {
        const [x, y] = viewport.worldToCanvas(tissue);

        expect(
          Math.hypot(x - at[0], y - at[1]),
          walked.join(', ')
        ).toBeLessThan(3);
      }
    };

    const line = ([x, y]: Point, [dx, dy]: Point): [Point, Point] => [
      [x, y],
      [x + dx, y + dy],
    ];
    const STEPS_OF: Record<string, () => Promise<unknown>> = {
      'pan with the mouse': () =>
        pan((by) =>
          drag(element, ...line(anywhere(), by), { button: 'middle' })
        ),
      'pan with a finger': () =>
        pan((by) => fingers(element, [line(anywhere(), by)])),
      setPan: () =>
        pan(([dx, dy]) => {
          const [x, y] = viewport.getPan();

          viewport.setPan([x + dx, y + dy]);
        }),
      'wheel in': () => zoom((at) => wheel(element, at, -120, { times: 5 })),
      'wheel out': () => zoom((at) => wheel(element, at, 120, { times: 3 })),
      'trackpad in': () =>
        zoom((at) => wheel(element, at, -3, { times: 12, pinch: true })),
      'trackpad out': () =>
        zoom((at) => wheel(element, at, 3, { times: 12, pinch: true })),
      'pinch in': () =>
        zoom(([x, y]) =>
          fingers(element, [
            line([x - 25, y], [-25, 0]),
            line([x + 25, y], [10, 0]),
          ])
        ),
      'zoom tool': () =>
        zoom((at) =>
          drag(element, ...line(at, [0, Math.round(between(-30, 40))]), {
            button: 'right',
          })
        ),
      setZoom: () =>
        zoom((at) => viewport.setZoom(viewport.getZoom() + between(-2, 4), at)),
      'setViewFraming zoom': async () =>
        viewport.setViewFraming({ zoom: 2 ** between(-1, 10) }),
      turn: async () =>
        viewport.setViewFraming({ rotation: Math.round(between(-180, 180)) }),
      'turn back': async () => viewport.setViewState({ rotation: 0 }),
      reset: async () => {
        viewport.resetViewState();
        expectWholeSlide();
      },
      'reset of the zoom alone': async () => {
        const { rotation } = viewport.getViewState();

        viewport.resetViewState({ resetPan: false, resetRotation: false });
        expect(viewport.getRotation()).toBeCloseTo(rotation, 6);
      },
      'reset in a wheel zoom': async () => {
        // One event, so that no second zoom starts after the reset.
        await wheel(element, anywhere(), -300);
        await new Promise((resolve) => setTimeout(resolve, 120));
        viewport.resetViewState();
        await atRest();
        expectWholeSlide();
      },
      resize: async () => {
        const before = pixels();

        size = [Math.round(between(230, 490)), Math.round(between(230, 490))];
        resizeTo(size);
        engine.resize(true, true);
        await atRest();
        // The tissue keeps its size, or the slide grows to fill the viewport. One
        // that was past the limit to do so goes back to it in a smaller one.
        // A turned one is as large as its angle needs, which the size changes.
        if (mapView().getRotation() === slideTurn) {
          expect(pixels(), walked.join(', ')).toBeCloseTo(
            Math.max(Math.min(before, LIMIT), pixelsAtFit()),
            6
          );
        }
      },
      'stored view': async () => {
        const stored = JSON.parse(JSON.stringify(viewport.getViewState()));
        const pose = JSON.stringify(viewport.getViewFraming());

        viewport.setViewFraming({ zoom: 3, pan: [5, 5], rotation: 10 });
        viewport.setViewState(stored);
        const { zoom: before, rotation } = JSON.parse(pose);

        expect(viewport.getViewFraming().zoom / before).toBeCloseTo(1, 6);
        expect(viewport.getRotation()).toBeCloseTo(rotation, 6);
      },
      'another slide': () =>
        open(pick(Object.keys(SLIDES).filter((name) => name !== shown))),
    };

    /** The viewport says what the map shows, inside its limits. */
    const expectInStep = () => {
      const view = mapView();
      const state = viewport.getViewState();
      const where = walked.join(', ');

      expect(state.resolution, where).toBe(view.getResolution());
      expect(state.centerIndex, where).toEqual(view.getCenter());
      expect(viewport.getViewFraming().zoom, where).toBeCloseTo(
        pixels() / pixelsAtFit(),
        6
      );

      const [columns, rows] = SLIDES[shown];
      const [cos, sin] = [
        Math.cos(view.getRotation()),
        Math.sin(view.getRotation()),
      ].map(Math.abs);
      // The whole slide at the angle that it has now: the map goes no further
      // out, and in no further than the limit unless the slide needs it.
      const least = Math.min(
        (size[0] * cos + size[1] * sin) / columns,
        (size[0] * sin + size[1] * cos) / rows
      );

      expect(pixels(), where).toBeGreaterThan(least - 1e-6);
      expect(pixels(), where).toBeLessThan(Math.max(LIMIT, least) + 1e-6);

      for (const point of [
        [0, 0],
        [size[0] / 2, size[1] / 2],
        [size[0] - 30, 50],
      ] as Point[]) {
        const world = viewport.canvasToWorld(point);
        const pixel = pixelOnMap(point);

        [0, 1].forEach((axis) =>
          expect(
            Math.abs(world[axis] * columns - pixel[axis]) * pixels(),
            where
          ).toBeLessThan(0.6)
        );

        const [x, y] = viewport.worldToCanvas(world);

        expect(Math.hypot(x - point[0], y - point[1]), where).toBeLessThan(0.6);
      }

      // The last event told of the view on display.
      expect(told, where).toEqual(viewport.getResolvedView().toICamera());
    };

    resizeTo(size);
    engine.resize(true, true);
    await open('slide');
    await atRest();

    for (let step = 0; step < STEPS; step++) {
      const name = pick(Object.keys(STEPS_OF));

      walked.push(name);
      await STEPS_OF[name]();
      await atRest();
      expectInStep();
    }
  });
});
