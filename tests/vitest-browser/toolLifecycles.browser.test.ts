// Tools on real panes whose life goes on: a drawing is cancelled, a pane is
// opened again under its ID, a tool is switched off and on, an engine goes.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  getEnabledElement,
  imageLoader,
  init as coreInit,
  RenderingEngine,
  setRenderBackend,
  utilities,
  type PlanarViewport,
  type Types,
} from '@cornerstonejs/core';
import {
  addTool,
  AdvancedMagnifyTool,
  annotation,
  cancelActiveManipulations,
  CrosshairsTool,
  destroy,
  Enums as ToolEnums,
  EraserTool,
  init,
  LengthTool,
  OrientationMarkerTool,
  ReferenceLinesTool,
  ScaleOverlayTool,
  SplineROITool,
  ToolGroupManager,
  UltrasoundDirectionalTool,
  VolumeCroppingControlTool,
  VolumeCroppingTool,
} from '@cornerstonejs/tools';
import { registerHeldImageStack, type HeldImageStack } from './harness';
import { mouseClick, mouseDrag, mouseMove } from './harness/tools';
import { wait } from './harness/wait';

const { OrientationAxis, ViewportType } = Enums;
const { state } = annotation;
const history = utilities.HistoryMemo.DefaultHistoryMemo;
const SIZE = 256;
const primary = {
  bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
};
type Point = [number, number];

let stacks: HeldImageStack[] = [];
let engines: RenderingEngine[] = [];
let elements: HTMLDivElement[] = [];

beforeEach(() => {
  coreInit();
  init();
  history.clear();
});

afterEach(() => {
  ToolGroupManager.destroy();
  state.removeAllAnnotations();
  engines.forEach((engine) => engine.destroy());
  engines = [];
  setRenderBackend('auto');
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  stacks = [];
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
  destroy();
});

/** Long enough for a few frames, and for a click that could become a double click. */
const settle = () => wait(150);
const afterClick = () => wait(550);

function addStack(
  name: string,
  options: Parameters<typeof registerHeldImageStack>[0] = {}
) {
  const stack = registerHeldImageStack({
    name,
    value: (slice, column) => 20 * slice + 2 * column,
    ...options,
  });
  stacks.push(stack);
  displaySetRegistry.add(name, { imageIds: stack.imageIds });
  return stack;
}

function createEngine(id: string) {
  const engine = new RenderingEngine(id);
  engines.push(engine);
  return engine;
}

function createElement() {
  const element = document.createElement('div');
  element.style.cssText = `width:${SIZE}px;height:${SIZE}px;position:absolute;top:0;left:${
    (elements.length % 2) * SIZE
  }px`;
  document.body.appendChild(element);
  elements.push(element);
  return element;
}

function openPane(
  engine: RenderingEngine,
  viewportId: string,
  {
    element = createElement(),
    type = ViewportType.PLANAR,
  }: { element?: HTMLDivElement; type?: Enums.ViewportType } = {}
) {
  engine.enableElement({ viewportId, type, element });
  return engine.getViewport<PlanarViewport>(viewportId);
}

async function mount(
  viewport: Pick<PlanarViewport, 'setDisplaySets'>,
  displaySetId: string,
  options: Record<string, unknown> = {}
) {
  await viewport.setDisplaySets({ displaySetId, options });
  await settle();
}

type ToolClass = { toolName: string };
function createGroup(
  id: string,
  tools: ToolClass[],
  viewports: Types.IViewport[],
  configuration: Record<string, Record<string, unknown>> = {}
) {
  const group = ToolGroupManager.createToolGroup(id);
  for (const tool of tools) {
    addTool(tool);
    group.addTool(tool.toolName, configuration[tool.toolName]);
  }
  for (const { id, renderingEngineId } of viewports)
    group.addViewport(id, renderingEngineId);
  return group;
}

const ofTool = ({ toolName }: ToolClass) =>
  state
    .getAllAnnotations()
    .filter((item) => item.metadata.toolName === toolName);

/** Adds a listener for as long as the callback runs. */
async function collect<T>(
  type: string,
  read: (event: CustomEvent) => T,
  callback: () => unknown
) {
  const seen: T[] = [];
  const listener = (event) => seen.push(read(event));
  eventTarget.addEventListener(type, listener);
  try {
    await callback();
  } finally {
    eventTarget.removeEventListener(type, listener);
  }
  return seen;
}

describe('a copied or restored spline', () => {
  const corners: Point[] = [
    [80, 80],
    [180, 80],
    [180, 180],
    [80, 180],
  ];

  /** Draws a spline with real clicks. The last click is on the first point. */
  async function drawSpline(element: HTMLDivElement) {
    for (const corner of [...corners, corners[0]]) {
      mouseMove(element, corner);
      mouseClick(element, corner);
      await afterClick();
    }
  }
  const paths = (element: HTMLElement) =>
    [...element.querySelectorAll<SVGPathElement>('svg path')]
      .filter((path) => path.getAttribute('d')?.length > 20)
      .map((path) => {
        const { x, y, width, height } = path.getBBox();
        return [x, y, x + width, y + height].map(Math.round);
      });

  async function openDrawn() {
    addStack('a');
    const pane = openPane(createEngine('engine'), 'pane');
    await mount(pane, 'a');
    const group = createGroup(
      'group',
      [SplineROITool, LengthTool, EraserTool],
      [pane]
    );
    group.setToolActive(SplineROITool.toolName, primary);
    await drawSpline(pane.element);
    expect(ofTool(SplineROITool)).toHaveLength(1);
    return { pane, group, original: ofTool(SplineROITool)[0] };
  }

  const serialize = <T>(value: T): T => JSON.parse(JSON.stringify(value));

  test.each([
    [
      'copyAnnotations',
      (uid: string) => {
        const { collectionId } = state.getAnnotation(uid);
        const [copy] = state.copyAnnotations([uid], {
          collectionId,
        }) as string[];
        state.removeAnnotation(uid);
        return copy;
      },
    ],
    [
      'save and restore',
      (uid: string) => {
        const snapshot = state.save();
        state.removeAnnotation(uid);
        expect(state.restore(snapshot)).toBe(true);
        return uid;
      },
    ],
    [
      'a snapshot through JSON',
      (uid: string) => {
        const snapshot = serialize(state.save());
        state.removeAnnotation(uid);
        expect(state.restore(snapshot)).toBe(true);
        return uid;
      },
    ],
    [
      'importLegacyAnnotations of JSON',
      (uid: string) => {
        const records = serialize([state.getAnnotation(uid)]);
        state.removeAnnotation(uid);
        state.importLegacyAnnotations(records);
        return uid;
      },
    ],
  ])(
    'by %s is drawn, measured, hit and edited as the original',
    async (_, make) => {
      const { pane, group, original } = await openDrawn();
      const [drawn] = paths(pane.element);
      const area = () =>
        [...pane.element.querySelectorAll('svg text')]
          .map((text) => text.textContent)
          .join();
      const text = area();
      expect(text).toContain('Area');

      const uid = make(original.annotationUID);
      const record = state.getAnnotation(uid);
      expect(record).not.toBe(original);
      // A press can come before the first frame draws the new record.
      const tool = group.getToolInstance(SplineROITool.toolName);
      expect(() =>
        tool.isPointNearTool(pane.element, record, [130, 72], 6)
      ).not.toThrow();
      pane.render();
      await settle();
      expect(paths(pane.element)).toEqual([drawn]);
      expect(area()).toBe(text);

      // Tools after the spline in the group still draw.
      group.setToolPassive(SplineROITool.toolName);
      group.setToolActive(LengthTool.toolName, primary);
      mouseDrag(pane.element, [20, 20], [60, 30]);
      await settle();
      expect(ofTool(LengthTool)).toHaveLength(1);
      expect(area()).toContain('mm');

      // Move a control point, then take that back.
      history.clear();
      const before = serialize(record.data.handles.points);
      mouseMove(pane.element, corners[2]);
      mouseDrag(pane.element, corners[2], [210, 210]);
      await settle();
      expect(ofTool(LengthTool)).toHaveLength(1);
      expect(record.data.handles.points).not.toEqual(before);
      expect(paths(pane.element)[0][2]).toBeGreaterThan(drawn[2] + 15);
      history.undo();
      await settle();
      expect(record.data.handles.points).toEqual(before);
      expect(paths(pane.element)).toContainEqual(drawn);
    },
    20000
  );

  test('keeps its shape apart from the original', async () => {
    const { pane, original } = await openDrawn();
    const [copy] = state.copyAnnotations([original.annotationUID], {
      collectionId: original.collectionId,
    }) as string[];
    const record = state.getAnnotation(copy);
    pane.render();
    await settle();
    const [drawn] = paths(pane.element);
    expect(paths(pane.element)).toEqual([drawn, drawn]);
    for (const point of record.data.handles.points) point[0] += 3;
    record.invalidated = true;
    pane.render();
    await settle();
    expect(paths(pane.element)[0]).toEqual(drawn);
    expect(paths(pane.element)[1][0]).toBeGreaterThan(drawn[0] + 15);
  }, 20000);
});

describe('the directional ultrasound tool', () => {
  async function open() {
    addStack('a');
    const engine = createEngine('engine');
    const pane = openPane(engine, 'pane');
    const coronal = openPane(engine, 'coronal');
    await mount(pane, 'a');
    await mount(coronal, 'a', { orientation: OrientationAxis.CORONAL });
    const group = createGroup(
      'group',
      [UltrasoundDirectionalTool, LengthTool],
      [pane, coronal]
    );
    group.setToolActive(UltrasoundDirectionalTool.toolName, primary);
    return { pane, coronal, group };
  }
  const count = () => ofTool(UltrasoundDirectionalTool).length;

  async function drawTwo(element: HTMLDivElement, left = 60) {
    const before = count();
    for (const y of [60, 160]) {
      mouseDrag(element, [left, y], [left + 100, y + 30]);
      await settle();
    }
    expect(count()).toBe(before + 2);
    expect(element.querySelectorAll('svg line').length).toBeGreaterThan(1);
  }

  test.each([
    ['cancelled', ({ pane }) => cancelActiveManipulations(pane.element), 1],
    [
      'cancelled as Escape does',
      ({ pane, group }) =>
        group
          .getToolInstance(UltrasoundDirectionalTool.toolName)
          .cancel(pane.element),
      0,
    ],
    ['taken back with Undo', () => history.undo(), 0],
    [
      'left for another tool',
      ({ group }) => {
        group.setToolPassive(UltrasoundDirectionalTool.toolName);
        group.setToolActive(LengthTool.toolName, primary);
        group.setToolPassive(LengthTool.toolName);
        group.setToolActive(UltrasoundDirectionalTool.toolName, primary);
      },
      undefined,
    ],
  ] as [
    string,
    (scene: Awaited<ReturnType<typeof open>>) => unknown,
    number | undefined,
  ][])('draws on after a drawing was %s', async (_, stop, kept) => {
    const scene = await open();
    const { element } = scene.pane;
    mouseClick(element, [100, 100]);
    await afterClick();
    mouseMove(element, [130, 110]);
    expect(count()).toBe(1);
    await stop(scene);
    await settle();
    if (kept !== undefined) expect(count()).toBe(kept);
    await drawTwo(element);
  });

  test('draws on after a press in a pane that it refuses', async () => {
    const { pane, coronal } = await open();
    mouseDrag(coronal.element, [60, 60], [160, 90]);
    await settle();
    expect(count()).toBe(0);
    await drawTwo(pane.element);
    mouseDrag(coronal.element, [60, 60], [160, 90]);
    await settle();
    await drawTwo(pane.element, 100);
  });

  test('makes one measurement of two clicks', async () => {
    const { pane } = await open();
    mouseClick(pane.element, [40, 220]);
    await afterClick();
    mouseMove(pane.element, [140, 235]);
    mouseClick(pane.element, [140, 235]);
    await afterClick();
    expect(count()).toBe(1);
    await drawTwo(pane.element);
  });
});

describe('a magnifying glass', () => {
  const GLASS = AdvancedMagnifyTool.toolName;
  const configuration = {
    [GLASS]: {
      magnifyingGlass: {
        radius: 40,
        zoomFactor: 2,
        zoomFactorList: [2, 3],
        autoPan: { enabled: true, padding: 10 },
      },
    },
  };
  const others = [CrosshairsTool, ReferenceLinesTool, ScaleOverlayTool];

  /** What a user sees of the glasses of a pane, and what the engine keeps. */
  function look(pane: PlanarViewport) {
    const box = pane.element.getBoundingClientRect();
    const pictures = [
      ...pane.element.querySelectorAll<HTMLElement>('.advancedMagnifyTool'),
    ].flatMap((glass) => {
      const { left, top, width, height } = glass.getBoundingClientRect();
      const centre = [left - box.left + width / 2, top - box.top + height / 2];
      if (getComputedStyle(glass).visibility === 'hidden') return [];
      // A glass that waits for its images stands outside of the pane.
      if (!width || centre[0] < 0 || centre[1] < 0) return [];
      // On the CPU a viewport draws on another canvas than on the GPU.
      const canvas = (
        getEnabledElement(glass as HTMLDivElement).viewport as PlanarViewport
      ).getCanvas();
      const { data } = canvas
        .getContext('2d')
        .getImageData(canvas.width / 2, canvas.height / 2, 1, 1);
      return [{ centre: centre.map(Math.round), grey: data[0] }];
    });
    const rings = [...pane.element.querySelectorAll('svg circle')]
      .filter((circle) => Number(circle.getAttribute('r')) > 30)
      .map((circle) =>
        ['cx', 'cy'].map((key) => Math.round(Number(circle.getAttribute(key))))
      );
    return {
      rings,
      pictures,
      viewports: pane.getRenderingEngine().getViewports().length,
    };
  }
  /** The grey of the pane at a place, next to what the glass covers. */
  function greyOf(pane: PlanarViewport, [x, y]: Point) {
    const canvas = pane.getCanvas();
    const scale = canvas.width / SIZE;
    return canvas.getContext('2d').getImageData(x * scale, y * scale, 1, 1)
      .data[0];
  }
  /** The ring and the picture are in one place, and the picture is of this slice. */
  function expectGlass(pane: PlanarViewport, at?: Point) {
    const { rings, pictures } = look(pane);
    expect(pictures).toHaveLength(1);
    expect(rings).toEqual([pictures[0].centre]);
    if (at) expect(rings).toEqual([at]);
    const near = greyOf(pane, pictures[0].centre as Point);
    expect(Math.abs(pictures[0].grey - near)).toBeLessThan(6);
  }
  const nothing = { rings: [], pictures: [] };

  async function open({ off = false } = {}) {
    addStack('a');
    const engine = createEngine('engine');
    const pane = openPane(engine, 'pane');
    await mount(pane, 'a', { initialImageIdIndex: 3 });
    const group = createGroup(
      'group',
      [AdvancedMagnifyTool, EraserTool, LengthTool],
      [pane],
      configuration
    );
    if (off) group.setToolDisabled(GLASS);
    group.setToolActive(GLASS, primary);
    return { engine, pane, group };
  }
  /** Places a glass with a click and gives its record. */
  async function place(pane: PlanarViewport, at: Point = [100, 100]) {
    const [record] = await collect(
      ToolEnums.Events.ANNOTATION_ADDED,
      (event) => event.detail.annotation,
      async () => {
        mouseClick(pane.element, at);
        await afterClick();
      }
    );
    await settle();
    expectGlass(pane, at);
    return record;
  }
  async function scrollTo(pane: PlanarViewport, index: number) {
    await pane.setImageIdIndex(index);
    await settle();
  }

  describe.each([
    ['at first', false],
    ['after the tool was off', true],
  ])('%s', (_, off) => {
    test('goes with its picture when its annotation is removed', async () => {
      const { pane } = await open({ off });
      const glass = await place(pane);
      expect(state.removeAnnotation(glass.annotationUID)).toBe(true);
      await settle();
      expect(look(pane)).toEqual({ ...nothing, viewports: 1 });
      await place(pane, [150, 150]);
    });

    test('goes with its picture under the eraser', async () => {
      const { pane, group } = await open({ off });
      const glass = await place(pane);
      group.setToolPassive(GLASS);
      group.setToolActive(EraserTool.toolName, primary);
      mouseClick(pane.element, [200, 200]);
      await afterClick();
      expectGlass(pane, [100, 100]);
      glass.isLocked = true;
      mouseClick(pane.element, [143, 100]);
      await afterClick();
      expectGlass(pane, [100, 100]);
      glass.isLocked = false;
      mouseClick(pane.element, [143, 100]);
      await afterClick();
      expect(look(pane)).toEqual({ ...nothing, viewports: 1 });
      expect(history.canUndo).toBe(false);
    });

    test('goes with its picture when all annotations are removed', async () => {
      const { pane } = await open({ off });
      const glass = await place(pane);
      const removed = await collect(
        ToolEnums.Events.ANNOTATION_REMOVED,
        (event) => event.detail.annotation,
        () => state.removeAllAnnotations()
      );
      await settle();
      expect(removed).toEqual([glass]);
      expect(look(pane)).toEqual({ ...nothing, viewports: 1 });
    });
  });

  test('follows its pane after another one on it went', async () => {
    const { pane } = await open();
    const [first] = await collect(
      ToolEnums.Events.ANNOTATION_ADDED,
      (event) => event.detail.annotation,
      async () => {
        for (const at of [
          [60, 60],
          [180, 180],
        ] as Point[]) {
          mouseClick(pane.element, at);
          await afterClick();
        }
      }
    );
    expect(look(pane).pictures).toHaveLength(2);
    state.removeAnnotation(first.annotationUID);
    await settle();
    expectGlass(pane, [180, 180]);
    await scrollTo(pane, 6);
    expectGlass(pane, [180, 180]);
  });

  test('is no finding, and a removal keeps the state of other tools', async () => {
    addStack('a');
    const engine = createEngine('engine');
    const panes = ['axial', 'side'].map((id) => openPane(engine, id));
    await mount(panes[0], 'a', { orientation: OrientationAxis.AXIAL });
    await mount(panes[1], 'a', { orientation: OrientationAxis.SAGITTAL });
    const group = createGroup(
      'group',
      [AdvancedMagnifyTool, EraserTool, LengthTool, ...others],
      panes,
      {
        ...configuration,
        [ReferenceLinesTool.toolName]: { sourceViewportId: 'side' },
      }
    );
    group.setToolActive(CrosshairsTool.toolName);
    group.setToolEnabled(ReferenceLinesTool.toolName);
    group.setToolEnabled(ScaleOverlayTool.toolName);
    group.setToolActive(LengthTool.toolName, primary);
    mouseDrag(panes[0].element, [20, 20], [60, 30]);
    await settle();
    group.setToolPassive(LengthTool.toolName);
    group.setToolActive(GLASS, primary);
    const lines = () => panes[0].element.querySelectorAll('svg line').length;
    const texts = () =>
      [...panes[0].element.querySelectorAll('svg text')].map(
        (text) => text.textContent
      );
    const before = lines();
    const scale = texts().find((text) => /cm|mm/.test(text));
    const [glass] = await collect(
      ToolEnums.Events.ANNOTATION_ADDED,
      (event) => event.detail.annotation,
      async () => {
        mouseClick(panes[0].element, [60, 180]);
        await afterClick();
      }
    );
    await settle();
    expect(look(panes[0]).pictures).toHaveLength(1);
    expect(state.getAllAnnotations().map((a) => a.metadata.toolName)).toEqual([
      LengthTool.toolName,
    ]);

    const removed = await collect(
      ToolEnums.Events.ANNOTATION_REMOVED,
      (event) => event.detail.annotation.metadata.toolName,
      () => state.removeAllAnnotations()
    );
    panes.forEach((pane) => pane.render());
    await settle();
    expect(removed.sort()).toEqual([GLASS, LengthTool.toolName].sort());
    expect(state.getAnnotation(glass.annotationUID)).toBeUndefined();
    expect(look(panes[0])).toMatchObject(nothing);
    expect(texts()).toContain(scale);
    // Only the line of the measurement went.
    expect(lines()).toBeLessThan(before);
    expect(lines()).toBeGreaterThan(2);
  });

  test('stays on its pane when another engine opens the same viewport ID', async () => {
    const { pane, group } = await open();
    await place(pane);
    const twin = openPane(createEngine('other'), 'pane');
    group.addViewport('pane', 'other');
    await mount(twin, 'a', { initialImageIdIndex: 3 });
    expect(look(twin)).toEqual({ ...nothing, viewports: 1 });
    expectGlass(pane, [100, 100]);
    engines[1].destroy();
    await scrollTo(pane, 5);
    expectGlass(pane, [100, 100]);
  });

  test('of another pane on the same slice stays under the eraser', async () => {
    const { engine, pane, group } = await open();
    const other = openPane(engine, 'other');
    await mount(other, 'a', { initialImageIdIndex: 3 });
    group.addViewport(other.id, engine.id);
    await place(pane);
    group.setToolPassive(GLASS);
    group.setToolActive(EraserTool.toolName, primary);
    mouseClick(other.element, [143, 100]);
    await afterClick();
    expectGlass(pane, [100, 100]);
  });

  type Scene = Awaited<ReturnType<typeof open>>;
  const reopen: [string, (scene: Scene) => PlanarViewport][] = [
    [
      'setViewports on the same element',
      ({ engine, pane }) => {
        engine.setViewports([
          {
            viewportId: 'pane',
            type: ViewportType.PLANAR,
            element: pane.element,
          },
        ]);
        return engine.getViewport<PlanarViewport>('pane');
      },
    ],
    [
      'enableElement on the same element',
      ({ engine, pane }) => openPane(engine, 'pane', { element: pane.element }),
    ],
    [
      'a pane that was closed first, on the same element',
      ({ engine, pane }) => {
        engine.disableElement('pane');
        return openPane(engine, 'pane', { element: pane.element });
      },
    ],
    [
      'a pane on a new element',
      ({ engine, pane }) => {
        engine.disableElement('pane');
        pane.element.remove();
        const element = document.createElement('div');
        element.style.cssText = pane.element.style.cssText;
        document.body.appendChild(element);
        elements.push(element);
        return openPane(engine, 'pane', { element });
      },
    ],
    [
      'a new engine with its IDs, made before the old one goes',
      ({ engine, pane }) => {
        const next = openPane(createEngine('engine'), 'pane');
        expect(engine.getViewports()).toEqual([pane]);
        engine.destroy();
        return next;
      },
    ],
  ];

  test.each(
    reopen.flatMap(([name, again]) =>
      (['gpu', 'cpu'] as const).map(
        (backend) => [name, backend, again] as const
      )
    )
  )('follows %s, on the %s', async (_, backend, open_) => {
    setRenderBackend(backend);
    const scene = await open();
    await place(scene.pane);
    const pane = open_(scene);
    await settle();
    // The old picture went with the old pane.
    expect(look(pane)).toEqual({ ...nothing, viewports: 1 });

    scene.group.addViewport('pane', 'engine');
    await mount(pane, 'a', { initialImageIdIndex: 3 });
    await settle();
    expectGlass(pane, [100, 100]);
    expect(look(pane).viewports).toBe(2);
    for (const slice of [4, 8]) {
      await scrollTo(pane, slice);
      expectGlass(pane, [100, 100]);
    }
    pane.setZoom(1.5);
    pane.render();
    await settle();
    expectGlass(pane);

    // One glass, one picture, also after another turn. Then it can go.
    const again = open_({
      ...scene,
      engine: pane.getRenderingEngine() as RenderingEngine,
      pane,
    });
    scene.group.addViewport('pane', 'engine');
    await mount(again, 'a', { initialImageIdIndex: 5 });
    await settle();
    expectGlass(again);
    mouseClick(again.element, [200, 200]);
    await afterClick();
    expect(look(again).pictures).toHaveLength(2);
    scene.group.setToolDisabled(GLASS);
    await settle();
    expect(look(again)).toEqual({ ...nothing, viewports: 1 });
  });

  test('follows a pane that joins its tool group after it shows an image', async () => {
    const scene = await open();
    await place(scene.pane);
    const pane = reopen[0][1](scene);
    await mount(pane, 'a', { initialImageIdIndex: 3 });
    // A group without the tool shows no glass.
    const plain = createGroup('plain', [LengthTool], [pane]);
    await settle();
    expect(look(pane)).toEqual({ ...nothing, viewports: 1 });
    plain.removeViewports('engine', 'pane');
    scene.group.addViewport('pane', 'engine');
    pane.render();
    await settle();
    expectGlass(pane, [100, 100]);
    expect(look(pane).viewports).toBe(2);
    await scrollTo(pane, 6);
    expectGlass(pane, [100, 100]);
  });

  test('stays in its place when the pane shows another patient', async () => {
    const { pane, engine, group } = await open();
    const glass = await place(pane);
    // Its ring takes a drag, between two of its handles.
    mouseMove(pane.element, [130, 130]);
    mouseDrag(pane.element, [130, 130], [160, 150]);
    await settle();
    expectGlass(pane, [130, 120]);
    addStack('b', {
      frameOfReferenceUID: 'other-frame',
      value: (slice, column) => 250 - 20 * slice - 2 * column,
      position: (slice) => 500 + slice,
    });
    await mount(pane, 'b', { initialImageIdIndex: 2 });
    await settle();
    expectGlass(pane, [130, 120]);
    await scrollTo(pane, 4);
    expectGlass(pane, [130, 120]);
    expect(glass.metadata.FrameOfReferenceUID).toBe('other-frame');

    const again = reopen[0][1]({ engine, pane, group });
    group.addViewport('pane', 'engine');
    await mount(again, 'a', { initialImageIdIndex: 3 });
    await settle();
    expectGlass(again, [130, 120]);
  });

  test('shows no picture where its ring is not drawn', async () => {
    const { pane, group } = await open();
    const glass = await place(pane);
    await mount(pane, 'a', { orientation: OrientationAxis.SAGITTAL });
    await settle();
    expect(look(pane)).toMatchObject(nothing);
    await mount(pane, 'a', { initialImageIdIndex: 3 });
    await settle();
    expectGlass(pane);

    glass.isVisible = false;
    pane.render();
    await settle();
    expect(look(pane)).toMatchObject(nothing);
    glass.isVisible = true;
    pane.render();
    await settle();
    expectGlass(pane);
    expect(group.getToolInstance(GLASS).mode).toBe(ToolEnums.ToolModes.Active);
  });

  test('leaves nothing of a pane that closes', async () => {
    const { engine, pane, group } = await open();
    const other = openPane(engine, 'other');
    await mount(other, 'a', { initialImageIdIndex: 3 });
    group.addViewport(other.id, engine.id);
    const glasses = [await place(pane), await place(other, [150, 150])];
    const groups = () => ToolGroupManager.getAllToolGroups().length;
    expect(groups()).toBe(3);

    engine.disableElement('pane');
    await settle();
    expect(engine.getViewports()).toHaveLength(2);
    expect(groups()).toBe(2);
    expect(pane.element.querySelector('.advancedMagnifyTool')).toBeNull();
    expectGlass(other, [150, 150]);
    await scrollTo(other, 5);
    expectGlass(other, [150, 150]);

    // The engine goes with a glass on a pane. The tool can still be turned off.
    engine.destroy();
    expect(() => group.setToolDisabled(GLASS)).not.toThrow();
    expect(groups()).toBe(1);
    for (const { annotationUID } of glasses)
      expect(state.getAnnotation(annotationUID)).toBeUndefined();
  });

  test('of one tool group stays when the tool of another goes off', async () => {
    const { engine, pane } = await open();
    const other = openPane(engine, 'other');
    await mount(other, 'a', { initialImageIdIndex: 3 });
    const second = createGroup(
      'second',
      [AdvancedMagnifyTool],
      [other],
      configuration
    );
    second.setToolActive(GLASS, primary);
    await place(pane);
    await place(other, [150, 150]);
    second.setToolDisabled(GLASS);
    await settle();
    expect(look(other)).toMatchObject(nothing);
    expectGlass(pane, [100, 100]);
  });
});

describe('the orientation marker', () => {
  const MARKER = OrientationMarkerTool.toolName;
  const axes = { [MARKER]: { overlayMarkerType: 2 } };
  const widgets = (pane: PlanarViewport) =>
    pane.getWidgets().filter((widget) => !widget.isDeleted?.()).length;

  async function openMarked(
    engineId: string,
    viewportId: string,
    groupId: string
  ) {
    const pane = openPane(createEngine(engineId), viewportId);
    await mount(pane, 'a', { orientation: OrientationAxis.SAGITTAL });
    const group = createGroup(groupId, [OrientationMarkerTool], [pane], axes);
    group.setToolEnabled(MARKER);
    await settle();
    return { pane, group, tool: group.getToolInstance(MARKER) };
  }

  test('shows in every engine, also with one viewport ID', async () => {
    addStack('a');
    const first = await openMarked('one', 'pane', 'first');
    const second = await openMarked('two', 'pane', 'second');
    expect([first.pane, second.pane].map(widgets)).toEqual([1, 1]);
    second.group.setToolDisabled(MARKER);
    expect([first.pane, second.pane].map(widgets)).toEqual([1, 0]);
    first.group.setToolDisabled(MARKER);
    expect(widgets(first.pane)).toBe(0);
  });

  // The panes of an engine draw into one canvas, as large as the largest pane.
  test('keeps its corner, to the byte, while a larger pane is open and after it', async () => {
    const openSquare = async (id: string, side: number) => {
      const element = createElement();
      element.style.width = element.style.height = `${side}px`;
      const pane = openPane(engines[0], id, { element });
      await mount(pane, 'a', { orientation: OrientationAxis.SAGITTAL });
      return pane;
    };
    addStack('a');
    createEngine('one');
    // A marker of 37.5 pixels.
    const pane = await openSquare('pane', 250);
    const group = createGroup('first', [OrientationMarkerTool], [pane], {
      [MARKER]: { orientationWidget: { minPixelSize: 10 } },
    });
    const picture = async () => {
      pane.render();
      await settle();
      const { width, height } = pane.getCanvas();
      const context = pane.getCanvas().getContext('2d');
      return [...context.getImageData(0, 0, width, height).data];
    };
    const plain = await picture();
    const changes = (a: number[], b: number[]) =>
      a.filter((value, byte) => value !== b[byte]).length;

    group.setToolEnabled(MARKER);
    await settle();
    const before = await picture();
    expect(changes(before, plain)).toBeGreaterThan(500);

    await openSquare('large', 600);
    expect(changes(await picture(), before)).toBe(0);
    engines[0].disableElement('large');
    expect(changes(await picture(), before)).toBe(0);
  });

  test('of one tool group shows in two engines', async () => {
    addStack('a');
    const { pane, group, tool } = await openMarked('one', 'pane', 'first');
    const twin = openPane(createEngine('two'), 'pane');
    await mount(twin, 'a', { orientation: OrientationAxis.SAGITTAL });
    group.addViewport('pane', 'two');
    await settle();
    expect([pane, twin].map(widgets)).toEqual([1, 1]);
    const [widget] = pane.getWidgets();
    // A mount in one engine keeps the marker of the other one.
    await mount(twin, 'a', { orientation: OrientationAxis.CORONAL });
    expect([pane, twin].map(widgets)).toEqual([1, 1]);
    expect(pane.getWidgets()[0]).toBe(widget);
    group.setToolDisabled(MARKER);
    expect([pane, twin].map(widgets)).toEqual([0, 0]);
    expect(tool._resizeObservers.size).toBe(0);
  });

  test.each([
    ['disabled', (group) => group.setToolDisabled(MARKER)],
    ['destroyed', ({ id }) => ToolGroupManager.destroyToolGroup(id)],
  ])('is %s after its engine went', async (_, stop) => {
    addStack('a');
    const { pane, group, tool } = await openMarked('one', 'pane', 'first');
    const other = await openMarked('two', 'other', 'second');
    const [widget] = pane.getWidgets();
    engines[0].destroy();
    expect(() => stop(group)).not.toThrow();
    expect(widget.isDeleted()).toBe(true);
    expect(tool._resizeObservers.size).toBe(0);
    expect(tool._toolGroupViewportAddedListener).toBeNull();
    expect(widgets(other.pane)).toBe(1);
  });

  test('waits for a custom marker, also when its pane is opened again meanwhile', async () => {
    addStack('a');
    const pane = openPane(createEngine('one'), 'pane');
    await mount(pane, 'a', { orientation: OrientationAxis.SAGITTAL });
    const group = createGroup('first', [OrientationMarkerTool], [pane], {
      [MARKER]: { overlayMarkerType: 3 },
    });
    const tool = group.getToolInstance(MARKER);
    const arrive: ((actor: unknown) => void)[] = [];
    tool.createCustomActor = () =>
      new Promise((resolve) => arrive.push(resolve));
    const actor = () =>
      tool.createAnnotationCube(tool.configuration.overlayConfiguration[1]);
    group.setToolEnabled(MARKER);
    const again = openPane(engines[0], 'pane', { element: pane.element });
    group.addViewport('pane', 'one');
    await mount(again, 'a', { orientation: OrientationAxis.SAGITTAL });
    expect(arrive).toHaveLength(1);
    arrive[0](actor());
    await settle();
    expect(arrive).toHaveLength(2);
    arrive[1](actor());
    await settle();
    expect(widgets(again)).toBe(1);

    // Turned off while the next one loads.
    group.setToolDisabled(MARKER);
    group.setToolEnabled(MARKER);
    group.setToolDisabled(MARKER);
    arrive[2](actor());
    await settle();
    expect(widgets(again)).toBe(0);
    expect(tool.orientationMarkers).toEqual({});
  });

  test('comes back on a pane that is opened again', async () => {
    addStack('a');
    const { pane, group, tool } = await openMarked('one', 'pane', 'first');
    const again = openPane(engines[0], 'pane', { element: pane.element });
    group.addViewport('pane', 'one');
    await mount(again, 'a', { orientation: OrientationAxis.SAGITTAL });
    expect(widgets(again)).toBe(1);

    // It follows the size and the display sets of the pane until it is off.
    const calls = [
      vi.spyOn(tool, 'resize'),
      vi.spyOn(tool, 'initViewports'),
    ].map(({ mock }) => mock.calls);
    async function change(width: number, orientation: string) {
      calls.forEach((seen) => (seen.length = 0));
      again.element.style.width = `${width}px`;
      await mount(again, 'a', { orientation });
      await settle();
      return calls.map((seen) => seen.length > 0);
    }
    expect(await change(200, OrientationAxis.CORONAL)).toEqual([true, true]);
    group.setToolDisabled(MARKER);
    expect(await change(220, OrientationAxis.AXIAL)).toEqual([false, false]);
  });
});

describe('the crop lines', () => {
  const CROP = VolumeCroppingTool.toolName;
  const LINES = VolumeCroppingControlTool.toolName;

  async function open() {
    addStack('a', { sliceCount: 32 });
    const engine = createEngine('engine');
    const threeD = openPane(engine, 'threeD', {
      type: ViewportType.VOLUME_3D,
    });
    const axial = openPane(engine, 'axial');
    await mount(threeD, 'a');
    await mount(axial, 'a', { orientation: OrientationAxis.AXIAL });
    await axial.ensureVolume();
    const box = createGroup('box', [VolumeCroppingTool], [threeD]);
    const lines = createGroup('lines', [VolumeCroppingControlTool], [axial]);
    box.setToolActive(CROP, primary);
    lines.setToolActive(LINES, primary);
    await settle();
    const crop = box.getToolInstance(CROP);
    crop.setClippingPlanesVisible(true);
    await settle();

    /** The place of the lower x plane in the box, in the lines and on the mapper. */
    const planes = () => {
      const [mapped] = crop._getVolumeMapper(threeD).getClippingPlanes();
      return [
        crop.originalClippingPlanes[0].origin[0],
        lines.getToolInstance(LINES).clippingPlanes[0]?.origin[0],
        mapped?.getOrigin()[0],
      ].map((x) => (x === undefined ? undefined : Math.round(x * 10) / 10));
    };
    /** Drags the lower x line by some pixels. */
    async function dragLine(pixels: number) {
      const z = axial.getResolvedView().toICamera().focalPoint[2];
      const control = lines.getToolInstance(LINES);
      const [x] = control.clippingPlanes[0].origin;
      const from = axial.worldToCanvas([x, 8, z]) as Point;
      mouseMove(axial.element, from);
      mouseDrag(axial.element, from, [from[0] + pixels, from[1]]);
      await settle();
    }
    /** What a drag of the sphere on the lower x face does. */
    async function moveSphere(by: number) {
      crop.originalClippingPlanes = crop.originalClippingPlanes.map(
        ({ origin: [x, y, z], normal }, i) => ({
          origin: [i === 0 ? x + by : x, y, z],
          normal: [...normal],
        })
      );
      crop._applyClippingPlanesToMapper(crop._getVolumeMapper(threeD));
      crop._notifyClippingPlanesChanged(threeD);
      await settle();
    }
    return { box, lines, crop, planes, dragLine, moveSphere };
  }
  const expectMoved = (from: number, planes: number[]) => {
    expect(planes[1]).toBeGreaterThan(from + 1);
    expect(planes).toEqual([planes[1], planes[1], planes[1]]);
  };

  test('move the box again after the crop tool was off and on', async () => {
    const { box, crop, planes, dragLine } = await open();
    const [start] = planes();
    await dragLine(20);
    expectMoved(start, planes());
    for (let round = 0; round < 2; round++) {
      box.setToolDisabled(CROP);
      box.setToolActive(CROP, primary);
      crop.setClippingPlanesVisible(true);
      const [before] = planes();
      await dragLine(20);
      expectMoved(before, planes());
    }
  });

  test('keep a move that was made while the crop tool was off', async () => {
    const { box, crop, planes, dragLine } = await open();
    const [start] = planes();
    box.setToolDisabled(CROP);
    await dragLine(20);
    const [, moved] = planes();
    expect(moved).toBeGreaterThan(start + 1);
    box.setToolActive(CROP, primary);
    crop.setClippingPlanesVisible(true);
    await settle();
    expect(planes()).toEqual([moved, moved, moved]);
  });

  test('follow the box again after the line tool was off and on', async () => {
    const { lines, planes, moveSphere } = await open();
    lines.setToolDisabled(LINES);
    await moveSphere(2);
    lines.setToolActive(LINES, primary);
    await settle();
    let [box] = planes();
    expect(planes()).toEqual([box, box, box]);
    await moveSphere(2);
    [box] = planes();
    expect(planes()).toEqual([box, box, box]);
  });

  test('keep the last move of the box, made while the line tool was off', async () => {
    const { box, lines, crop, planes, dragLine, moveSphere } = await open();
    await dragLine(20);
    lines.setToolDisabled(LINES);
    await moveSphere(3);
    const [moved, stale] = planes();
    expect(moved).toBeGreaterThan(stale + 2);
    box.setToolDisabled(CROP);
    lines.setToolActive(LINES, primary);
    box.setToolActive(CROP, primary);
    crop.setClippingPlanesVisible(true);
    await settle();
    expect(planes()).toEqual([moved, moved, moved]);
  });

  test('can be switched off after the pane went', async () => {
    const { box, lines } = await open();
    engines[0].destroy();
    expect(() => box.setToolDisabled(CROP)).not.toThrow();
    expect(() => lines.setToolDisabled(LINES)).not.toThrow();
  });
});
