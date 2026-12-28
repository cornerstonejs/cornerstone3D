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
  eventTarget,
  init,
  RenderingEngine,
  type Types,
  type WSIViewport,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import { mouseDrag, recordEvents } from './harness';
import { readScreen } from './harness/screenPixels';
import {
  importMicroscopyViewer,
  loadMicroscopyViewer,
  registerSlide,
  type SlideImage,
} from './harness/slide';

// How far the view of a slide goes in the real microscopy viewer, and a
// measurement that stays on its tissue. The slide is 1 by 1 mm.

const { Events, ViewportType } = Enums;
const {
  LengthTool,
  RectangleROITool,
  ToolGroupManager,
  Enums: ToolEnums,
} = tools;
const GREYS = [25, 90, 160, 230] as [number, number, number, number];
const WIDTH = 480;
const HEIGHT = 400;

let engine: RenderingEngine;
let element: HTMLDivElement;

beforeAll(loadMicroscopyViewer, 60000);

beforeEach(() => {
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  [LengthTool, RectangleROITool].forEach((tool) => tools.addTool(tool));
  engine = new RenderingEngine('slides');
  element = document.createElement('div');
  element.style.width = `${WIDTH}px`;
  element.style.height = `${HEIGHT}px`;
  document.body.appendChild(element);
  registerSlide('slide', GREYS);
});

afterEach(() => {
  engine.destroy();
  tools.destroy();
  cache.purgeCache();
  displaySetRegistry.clear();
  element.remove();
});

const isRendered = (viewport: WSIViewport) =>
  expect
    .poll(() => viewport.viewportStatus, { timeout: 10000 })
    .toBe('rendered');

async function openSlide(viewportId = 'pane', pane = element) {
  engine.enableElement({
    viewportId,
    type: ViewportType.WHOLE_SLIDE,
    element: pane,
  });

  const viewport = engine.getViewport(viewportId) as unknown as WSIViewport;

  await viewport.setDisplaySets({ displaySetId: 'slide' });
  await isRendered(viewport);

  return viewport;
}

/** The box of the slide on the canvas: left, top, right and bottom. */
function slideBox(viewport: WSIViewport, size = [1, 1]) {
  const [a, b] = [
    [0, 0, 0],
    [...size, 0],
  ].map((corner) => viewport.worldToCanvas(corner as Types.Point3));

  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
  ];
}

const centreOf = (viewport: WSIViewport) =>
  viewport.canvasToWorld([element.clientWidth / 2, element.clientHeight / 2]);

/** Each value within `by`, by default one pixel of the screen. */
function expectClose(actual: ArrayLike<number>, expected: number[], by = 1) {
  expected.forEach((value, index) =>
    expect(
      Math.abs(actual[index] - value),
      `${Array.from(actual)} against ${expected}`
    ).toBeLessThanOrEqual(by)
  );
}

function resizeTo(width: number, height: number) {
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  engine.resize(true, true);
}

describe('the view of a slide', () => {
  test('opens on the whole slide in the middle, and gets no smaller', async () => {
    const viewport = await openSlide();

    expectClose(slideBox(viewport), [40, 0, 440, 400]);
    expect(viewport.getViewFraming().zoom).toBeCloseTo(1, 6);

    viewport.setViewFraming({ zoom: 0.3 });
    expectClose(slideBox(viewport), [40, 0, 440, 400]);

    viewport.setViewFraming({ zoom: 50 });
    expect(viewport.getViewFraming().zoom).toBeCloseTo(50, 6);
  });

  // A thumbnail among the images, or one image alone, made the viewer stop at
  // the levels of the slide: it opened cut off, and zoomed no further than one
  // pixel of the slide for one of the screen.
  test.each<[string, SlideImage[]]>([
    [
      'with a thumbnail',
      [
        { columns: 2048, rows: 2048 },
        { columns: 1024, rows: 1024 },
        { columns: 512, rows: 512, flavor: 'THUMBNAIL' },
      ],
    ],
    ['of one level', [{ columns: 1024, rows: 1024 }]],
    [
      'with a label and an overview of the glass',
      [
        { columns: 300, rows: 600, flavor: 'LABEL' },
        { columns: 2048, rows: 2048 },
        { columns: 512, rows: 512 },
        { columns: 900, rows: 300, flavor: 'OVERVIEW' },
      ],
    ],
  ])(
    'opens a slide %s on the whole slide, and zooms in on it',
    async (_, images) => {
      registerSlide('slide', GREYS, { images });

      const viewport = await openSlide();

      expectClose(slideBox(viewport), [40, 0, 440, 400]);
      viewport.setViewFraming({ zoom: 30 });
      expect(viewport.getViewFraming().zoom).toBeCloseTo(30, 6);
      expect(viewport.getViewState().resolution).toBeLessThan(1);
    }
  );

  test('shows the whole slide in a small pane, at the same zoom levels', async () => {
    const level = (await openSlide()).getZoom();

    engine.disableElement('pane');
    element.style.width = '120px';
    element.style.height = '100px';

    const viewport = await openSlide();

    expectClose(slideBox(viewport), [10, 0, 110, 100]);
    // 100 pixels in place of 400: two levels less.
    expect(viewport.getZoom()).toBeCloseTo(level - 2, 6);
    viewport.setZoom(viewport.getZoom());
    expectClose(slideBox(viewport), [10, 0, 110, 100]);
  });

  test('loads more detail for a zoom', async () => {
    const { webClient } = (
      displaySetRegistry.get('slide') as unknown as {
        options: { webClient: { retrieveInstanceFrames: unknown } };
      }
    ).options;
    const retrieve = webClient.retrieveInstanceFrames as (args: {
      sopInstanceUID: string;
    }) => Promise<ArrayBuffer[]>;
    const levels = new Set<string>();

    webClient.retrieveInstanceFrames = (
      args: Parameters<typeof retrieve>[0]
    ) => {
      levels.add(args.sopInstanceUID);

      return retrieve(args);
    };

    const viewport = await openSlide();

    // The level of 512 pixels a side is enough for the fit.
    expect([...levels]).toEqual(['1.2.3.3.2']);

    viewport.setViewFraming({ zoom: 4 });
    await expect.poll(() => [...levels]).toContain('1.2.3.3.1');
    await isRendered(viewport);
  });

  test('comes with an overview, a scale and the position of the pointer in millimetres', async () => {
    await openSlide();
    expect(
      element.querySelector('.ol-overviewmap-map').getBoundingClientRect().width
    ).toBeGreaterThan(0);
    await expect.poll(() => element.innerText).toMatch(/\d (\u00b5|\u03bc|m)m/);

    // The middle of the slide, which is 1 by 1 mm.
    const { left, top } = element.getBoundingClientRect();

    element.querySelector('.ol-viewport').dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        clientX: left + WIDTH / 2,
        clientY: top + HEIGHT / 2,
      })
    );
    await expect
      .poll(() => element.innerText)
      .toMatch(/\(0\.(49|50)\d*, 0\.(49|50)\d*\)/);
  });

  test('gives the overview a size that suits the pane, also after a resize and in a pane that was hidden', async () => {
    const overviewWidth = () =>
      element.querySelector('.ol-overviewmap-map').getBoundingClientRect()
        .width;

    await openSlide();

    const large = overviewWidth();

    resizeTo(240, 200);

    const small = overviewWidth();

    expect(small).toBeLessThan(large * 0.6);
    engine.disableElement('pane');
    await openSlide();
    expect(overviewWidth()).toBe(small);
    engine.disableElement('pane');

    element.style.display = 'none';
    engine.enableElement({
      viewportId: 'pane',
      type: ViewportType.WHOLE_SLIDE,
      element,
    });

    const viewport = engine.getViewport('pane') as unknown as WSIViewport;

    await viewport.setDisplaySets({ displaySetId: 'slide' });
    engine.resize(true, true);
    element.style.display = '';
    resizeTo(WIDTH, HEIGHT);
    await isRendered(viewport);
    expect(overviewWidth()).toBe(large);
    expectClose(slideBox(viewport), [40, 0, 440, 400]);
  });

  test('comes back after the browser took its WebGL context away', async () => {
    registerSlide('slide', [90, 90, 90, 90]);

    const viewport = await openSlide();
    const colour = async () => (await readScreen(element))(240, 150);
    // The layer of the drawings of the viewer has a canvas without WebGL.
    const contexts = [
      ...element.querySelectorAll<HTMLCanvasElement>('.ol-layers canvas'),
    ]
      .map(
        (canvas) => canvas.getContext('webgl2') ?? canvas.getContext('webgl')
      )
      .filter(Boolean)
      .map((context) => context.getExtension('WEBGL_lose_context'));

    expect(contexts.length).toBeGreaterThan(0);
    contexts.forEach((context) => context.loseContext());
    await expect.poll(colour).not.toEqual([90, 90, 90]);
    contexts.forEach((context) => context.restoreContext());
    await expect.poll(colour).toEqual([90, 90, 90]);
    await isRendered(viewport);
  });

  test('stops at the edges of the slide', async () => {
    const viewport = await openSlide();

    for (const [pan, edge, at] of [
      [[5000, 0], 0, 0],
      [[-5000, 0], 2, WIDTH],
      [[0, 5000], 1, 0],
      [[0, -5000], 3, HEIGHT],
    ] as [Types.Point2, number, number][]) {
      viewport.setViewFraming({ zoom: 4, pan: [0, 0] });
      viewport.setViewFraming({ pan });
      expectClose([slideBox(viewport)[edge]], [at]);
    }
  });

  test('keeps its magnification and its middle in another size, and fills a larger one', async () => {
    const viewport = await openSlide();

    viewport.setViewFraming({ zoom: 3, pan: [20, 10] });

    const centre = centreOf(viewport);
    const widthOnScreen = () => {
      const [left, , right] = slideBox(viewport);

      return right - left;
    };
    const width = widthOnScreen();

    resizeTo(300, 340);
    expectClose(centreOf(viewport), centre, 0.001);
    expectClose([widthOnScreen()], [width]);

    viewport.setViewFraming({ zoom: 1 });
    resizeTo(490, 490);
    expectClose(slideBox(viewport), [0, 0, 490, 490]);
  });

  test('a slide that was turned at the fit is whole again with the turn back', async () => {
    const viewport = await openSlide();

    viewport.setViewFraming({ rotation: 45 });
    await isRendered(viewport);
    expect(viewport.getViewFraming().zoom).toBeGreaterThan(1.4);
    viewport.setViewFraming({ rotation: 0 });
    await isRendered(viewport);
    expectClose(slideBox(viewport), [40, 0, 440, 400]);
  });

  describe('goes back to the whole slide with a reset', () => {
    /** The view that the slide opened with, and the camera events after it. */
    async function openAndRecord() {
      const viewport = await openSlide();
      const poseOf = () => {
        const map = viewport.getView();

        return [...map.getCenter(), map.getResolution(), map.getRotation()];
      };

      return {
        viewport,
        opened: poseOf(),
        poseOf,
        events: recordEvents(element, [
          Events.CAMERA_MODIFIED,
          Events.CAMERA_RESET,
        ]),
      };
    }

    test('from any zoom, pan and rotation, with one event', async () => {
      const { viewport, opened, poseOf, events } = await openAndRecord();

      viewport.setViewFraming({ zoom: 13, pan: [40, -25], rotation: 40 });
      await isRendered(viewport);
      events.clear();
      viewport.resetViewState();
      expectClose(poseOf(), opened, 1e-6);
      expectClose(slideBox(viewport), [40, 0, 440, 400]);
      await isRendered(viewport);
      expect(events.events.map(({ type }) => type)).toEqual([
        Events.CAMERA_MODIFIED,
        Events.CAMERA_RESET,
      ]);
    });

    test('from the larger size of a turned slide, also after a resize', async () => {
      const { viewport } = await openAndRecord();

      // A turned slide has no border, so at the fit it shows larger meanwhile.
      viewport.setViewFraming({ rotation: 45 });
      expect(viewport.getViewFraming().zoom).toBeGreaterThan(1.4);
      resizeTo(400, 300);
      viewport.resetViewState();
      expectClose(slideBox(viewport), [50, 0, 350, 300]);
      expect(viewport.getRotation()).toBeCloseTo(0, 6);
    });

    test('in a viewport that opened hidden and has no size yet', async () => {
      element.style.display = 'none';
      engine.enableElement({
        viewportId: 'pane',
        type: ViewportType.WHOLE_SLIDE,
        element,
      });

      const viewport = engine.getViewport('pane') as unknown as WSIViewport;

      await viewport.setDisplaySets({ displaySetId: 'slide' });
      viewport.setViewState({ rotation: 30 });
      viewport.resetViewState();
      element.style.display = '';
      resizeTo(WIDTH, HEIGHT);
      await isRendered(viewport);
      expectClose(slideBox(viewport), [40, 0, 440, 400]);
      expect(viewport.getRotation()).toBeCloseTo(0, 6);
    });

    test('while it is hidden, for the size that it shows with', async () => {
      const { viewport } = await openAndRecord();

      viewport.setViewFraming({ zoom: 13, pan: [40, -25], rotation: 40 });
      element.style.display = 'none';
      engine.resize(true, true);
      viewport.resetViewState();
      element.style.display = '';
      resizeTo(300, 340);
      expectClose(slideBox(viewport), [0, 20, 300, 320]);
    });
  });
});

test('a length on a slide is in millimetres and stays on its tissue', async () => {
  const viewport = await openSlide();
  const group = ToolGroupManager.createToolGroup('slides');

  group.addTool(LengthTool.toolName);
  group.setToolActive(LengthTool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });
  group.addViewport(viewport.id, 'slides');
  // A quarter of the slide, which shows 400 pixels large.
  mouseDrag(element, [200, 150], [300, 150], { steps: 4 });

  const [annotation] = tools.annotation.state.getAllAnnotations();
  const measured = () =>
    Object.values(annotation.data.cachedStats)[0] as {
      length: number;
      unit: string;
    };
  const expectOnTissue = async () => {
    await expect
      .poll(() => {
        const line = element.querySelector('.svg-layer line');
        const ends = ['x1', 'y1', 'x2', 'y2'].map((name) =>
          Number(line?.getAttribute(name))
        );
        const expected = annotation.data.handles.points.flatMap((point) =>
          viewport.worldToCanvas(point)
        );

        return Math.max(
          ...ends.map((value, index) => Math.abs(value - expected[index]))
        );
      })
      .toBeLessThan(1);
    expect(measured().unit).toBe('mm');
    expect(measured().length).toBeCloseTo(0.25, 2);
  };

  await expect.poll(() => measured()?.length).toBeGreaterThan(0);
  await expectOnTissue();

  viewport.setViewFraming({ zoom: 2, pan: [30, 10] });
  await expectOnTissue();

  viewport.setViewFraming({ rotation: 70 });
  await expectOnTissue();

  resizeTo(400, 300);
  await expectOnTissue();

  // A click on it in a list, while the view is at another place of the slide.
  viewport.setViewFraming({ zoom: 12, rotation: 0, pan: [-150, -100] });

  const [start] = annotation.data.handles.points;
  const place = () => viewport.worldToCanvas(start);

  expect(place()[0]).toBeLessThan(0);
  viewport.setViewReference(JSON.parse(JSON.stringify(annotation.metadata)));
  expectClose(place(), [200, 150]);
  expect(viewport.getViewFraming().zoom).toBeCloseTo(12, 6);
  await expectOnTissue();
});

test('an area on a slide is in square millimetres, without pixel values', async () => {
  const viewport = await openSlide();
  const group = ToolGroupManager.createToolGroup('slides');

  group.addTool(RectangleROITool.toolName);
  group.setToolActive(RectangleROITool.toolName, {
    bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
  });
  group.addViewport(viewport.id, 'slides');
  // A quarter by an eighth of the slide.
  mouseDrag(element, [200, 150], [300, 200], { steps: 4 });

  const [annotation] = tools.annotation.state.getAllAnnotations();
  const measured = () =>
    Object.values(annotation.data.cachedStats)[0] as Record<string, unknown>;

  await expect.poll(() => measured()?.area).toBeCloseTo(0.25 * 0.125, 3);
  expect(measured().areaUnit).toBe('mm\u00b2');
  expect(Number.isFinite(measured().mean)).toBe(false);
  await expect
    .poll(() => element.querySelector('.svg-layer text')?.textContent)
    .toMatch(/^Area: 0\.03\d* mm\u00b2$/);
});

test('a length on a slide also shows in another viewport with that slide', async () => {
  const viewport = await openSlide();
  const group = ToolGroupManager.createToolGroup('slides');
  const other = document.createElement('div');

  other.style.width = '300px';
  other.style.height = '300px';
  document.body.appendChild(other);

  try {
    await openSlide('other', other);
    group.addTool(LengthTool.toolName);
    group.setToolActive(LengthTool.toolName, {
      bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
    });
    ['pane', 'other'].forEach((id) => group.addViewport(id, 'slides'));
    mouseDrag(viewport.element, [200, 150], [300, 150], { steps: 4 });
    await expect
      .poll(() => other.querySelectorAll('.svg-layer line').length)
      .toBeGreaterThan(0);
  } finally {
    other.remove();
  }
});

describe('another slide in the same viewport', () => {
  test('opens whole and straight, whatever the view before was', async () => {
    registerSlide('next', GREYS, {
      images: [
        { columns: 2048, rows: 1024 },
        { columns: 512, rows: 256 },
      ],
      size: [1, 0.5],
    });

    const viewport = await openSlide();

    viewport.setViewFraming({ zoom: 9, pan: [30, 20], rotation: 70 });
    await viewport.setDisplaySets({ displaySetId: 'next' });
    expect(viewport.getRotation()).toBeCloseTo(0, 6);
    expect(viewport.getViewFraming().zoom).toBeCloseTo(1, 6);
    // The viewer shows the long side of such a slide upright.
    expectClose(slideBox(viewport, [1, 0.5]), [140, 0, 340, 400]);
    await isRendered(viewport);
  });

  test('takes the slide before away as soon as it starts to load', async () => {
    let deliver: () => void;
    const held = new Promise<void>((resolve) => {
      deliver = resolve;
    });

    registerSlide('slide', [160, 160, 160, 160]);
    registerSlide('next', [90, 90, 90, 90], {
      retrieveFrame: async ({ tile }) => held.then(tile),
    });

    const viewport = await openSlide();
    const colour = async () => (await readScreen(element))(200, 150);

    await expect.poll(colour).toEqual([160, 160, 160]);

    const opened = viewport.setDisplaySets({ displaySetId: 'next' });

    expect(element.querySelector('.DicomMicroscopyViewer')).toBeNull();
    expect(viewport.getDisplaySets()).toEqual([]);
    expect(viewport.viewportStatus).toBe('noData');
    await opened;
    // No pixel of it stays while the tiles of the other one are on their way.
    expect(await colour()).toEqual([0, 0, 0]);
    expect(viewport.viewportStatus).not.toBe('rendered');
    deliver();
    await expect.poll(colour, { timeout: 10000 }).toEqual([90, 90, 90]);
  });
});

test('a slide without a readable description is refused, and the next one opens', async () => {
  registerSlide('broken', GREYS);
  (
    displaySetRegistry.get('broken') as unknown as {
      options: { webClient: { getDICOMwebMetadata: () => void } };
    }
  ).options.webClient.getDICOMwebMetadata = () => {
    throw new Error('No description');
  };

  const viewport = await openSlide();
  const events = recordEvents(element, [Events.DISPLAY_SETS_CHANGED]);

  await expect(
    viewport.setDisplaySets({ displaySetId: 'broken' })
  ).rejects.toThrow('No description');
  expect(events.count(Events.DISPLAY_SETS_CHANGED)).toBe(0);
  expect(element.querySelector('.DicomMicroscopyViewer')).toBeNull();

  registerSlide('next', [90, 90, 90, 90]);
  await viewport.setDisplaySets({ displaySetId: 'next' });
  await expect
    .poll(async () => (await readScreen(element))(240, 200), {
      timeout: 10000,
    })
    .toEqual([90, 90, 90]);
});

describe('a slide whose server fails', () => {
  const failed: string[] = [];
  const listener = (event: Event) =>
    failed.push(
      (event as CustomEvent<Types.EventTypes.ImageLoadedFailedEventDetail>)
        .detail.imageId
    );

  beforeEach(() => {
    failed.length = 0;
    eventTarget.addEventListener(Events.IMAGE_LOAD_FAILED, listener);
  });

  afterEach(() =>
    eventTarget.removeEventListener(Events.IMAGE_LOAD_FAILED, listener)
  );

  const frameId = (instance: number, frame: number) =>
    `wadors:https://slide.test/studies/1.2.3.1/series/1.2.3.2/instances/1.2.3.3.${instance}/frames/${frame}`;

  async function open() {
    engine.enableElement({
      viewportId: 'pane',
      type: ViewportType.WHOLE_SLIDE,
      element,
    });

    const viewport = engine.getViewport('pane') as unknown as WSIViewport;

    await viewport.setDisplaySets({ displaySetId: 'slide' });

    return viewport;
  }

  test('for each frame is no slide that is rendered, and one that loads is', async () => {
    let isDown = true;

    registerSlide('slide', GREYS, {
      retrieveFrame: async ({ tile }) => {
        if (isDown) {
          throw new Error('503');
        }

        return tile();
      },
    });

    const viewport = await open();

    await expect
      .poll(() => viewport.viewportStatus, { timeout: 10000 })
      .toBe('loadFailed');
    // The four frames of the coarse level, each once.
    expect([...failed].sort()).toEqual(
      [1, 2, 3, 4].map((frame) => frameId(2, frame))
    );

    isDown = false;
    viewport.setViewFraming({ zoom: 4 });
    await isRendered(viewport);
  });

  test('for one frame tells which, and shows the rest', async () => {
    registerSlide('slide', [90, 90, 90, 90], {
      retrieveFrame: async ({ image, frameNumber, tile }) => {
        if (image.columns === 2048 && frameNumber === 28) {
          throw new Error('404');
        }

        return tile();
      },
    });

    const viewport = await open();

    await isRendered(viewport);
    expect(failed).toEqual([]);
    viewport.setViewFraming({ zoom: 5 });
    await expect.poll(() => failed).toEqual([frameId(1, 28)]);
    await isRendered(viewport);

    // The coarse level shows through the gap: pixel 896 is in the frame.
    const [x, y] = viewport.worldToCanvas([896 / 2048, 896 / 2048, 0]);

    expect((await readScreen(element))(Math.round(x), Math.round(y))).toEqual([
      90, 90, 90,
    ]);
  });
});
