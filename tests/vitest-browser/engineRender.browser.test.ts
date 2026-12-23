import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  getConfiguration,
  imageLoader,
  init as initCore,
  RenderingEngine,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  destroy as destroyTools,
  init as initTools,
  LengthTool,
  ToolGroupManager,
} from '@cornerstonejs/tools';
import {
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';
import { wait } from './harness/wait';

// What a render, a resize and a teardown of the rendering engine do to panes
// that draw on the GPU, on the CPU, and to both side by side.

const { Events, OrientationAxis, RenderBackends, RenderingEngineModeEnum } =
  Enums;
const { CPU, GPU } = RenderBackends;
const SIZE = 200;
/** Longer than the 0.1 s after which a CPU pane draws a sharper slice. */
const rest = () => wait(400);
const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

let stack: HeldImageStack;
let engine: RenderingEngine;
let elements: HTMLDivElement[] = [];
let engineMode: string;

beforeEach(() => {
  initCore();
  initTools();
  engineMode = getConfiguration().rendering.renderingEngineMode;
  stack = registerHeldImageStack({ name: 'engineRender', sliceCount: 8 });
  displaySetRegistry.add('ct', { imageIds: stack.imageIds });
});

afterEach(() => {
  if (!engine.hasBeenDestroyed) engine.destroy();
  getConfiguration().rendering.renderingEngineMode = engineMode as never;
  annotation.state.removeAllAnnotations();
  destroyTools();
  cache.purgeCache();
  stack.unregister();
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
});

type Pane = { viewport: PlanarViewport; draws: () => number };

/** Opens a pane, and counts the draws that it announces from then on. */
async function openPane(
  viewportId: string,
  renderBackend: string,
  options = {}
): Promise<Pane> {
  const element = document.createElement('div');

  element.style.cssText = `width:${SIZE}px;height:${SIZE}px;position:relative`;
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({
    viewportId,
    type: Enums.ViewportType.PLANAR,
    element,
  });

  const viewport = engine.getViewport<PlanarViewport>(viewportId);
  let count = 0;

  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: { renderBackend, ...options },
  } as never);
  await rest();
  element.addEventListener(Events.IMAGE_RENDERED, () => count++);

  return {
    viewport,
    draws: () => {
      const since = count;

      count = 0;

      return since;
    },
  };
}

const drawnOn = ({ viewport }: Pane) => viewport.getRenderPlan()[0].draw;

describe.each([
  ['context pool', RenderingEngineModeEnum.ContextPool],
  ['tiled', RenderingEngineModeEnum.Tiled],
])('The %s engine', (_name, mode) => {
  beforeEach(() => {
    getConfiguration().rendering.renderingEngineMode = mode as never;
    engine = new RenderingEngine('engine');
  });

  const views = {
    'a stack': {},
    'an MPR': { orientation: OrientationAxis.SAGITTAL },
  };
  const calls = {
    'render()': () => engine.render(),
    'renderViewports()': () => engine.renderViewports(['pane']),
    'renderViewport()': () => engine.renderViewport('pane'),
  };

  test.each(
    [CPU, GPU].flatMap((backend) =>
      Object.keys(views).flatMap((view) =>
        Object.keys(calls).map((call) => ({ backend, view, call }))
      )
    )
  )(
    'draws $view on the $backend once in the next frame of $call',
    async ({ backend, view, call }) => {
      const pane = await openPane('pane', backend, views[view]);

      expect(drawnOn(pane) === 'canvas').toBe(backend === CPU);
      // The picture itself comes back, and not only the event.
      const canvas = pane.viewport.getCanvas();
      const context = canvas.getContext('2d');
      const centre = () =>
        context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3];
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      expect(centre()).toBe(0);
      calls[call]();
      calls[call]();
      // Not in the task of the call, so many calls give one draw.
      expect(pane.draws()).toBe(0);
      await frame();
      await frame();
      expect(pane.draws()).toBe(1);
      expect(centre()).toBe(255);
      expect(pane.viewport.viewportStatus).toBe(Enums.ViewportStatus.RENDERED);
      await rest();
      expect(pane.draws()).toBe(0);
    }
  );

  test('draws panes of both kinds in one frame, and then runs its tasks', async () => {
    const [cpu, gpu] = [await openPane('cpu', CPU), await openPane('gpu', GPU)];
    const order: string[] = [];

    for (const { viewport } of [cpu, gpu]) {
      viewport.element.addEventListener(Events.IMAGE_RENDERED, () =>
        order.push(viewport.id)
      );
    }
    engine.registerAfterRenderTask((ids) =>
      order.push(`task: ${[...ids].sort()}`)
    );
    engine.render();
    await rest();

    expect(order.slice(0, 2).sort()).toEqual(['cpu', 'gpu']);
    expect(order.slice(2)).toEqual(['task: cpu,gpu']);
  });

  test('gives a listener of a CPU draw that asks for another one the next frame', async () => {
    const pane = await openPane('pane', CPU);
    let left = 3;

    pane.viewport.element.addEventListener(Events.IMAGE_RENDERED, () => {
      if (left-- > 0) engine.render();
    });
    engine.render();
    await rest();
    expect(pane.draws()).toBe(4);
  });

  test('shows an annotation that an application changed', async () => {
    const pane = await openPane('pane', CPU);
    const { viewport } = pane;

    addTool(LengthTool);
    const group = ToolGroupManager.createToolGroup('group');
    group.addTool(LengthTool.toolName);
    group.addViewport(viewport.id, engine.id);
    group.setToolEnabled(LengthTool.toolName);

    const points = [
      [4, 4, 0],
      [12, 4, 0],
    ];
    const length = LengthTool.createAnnotation({
      metadata: {
        toolName: LengthTool.toolName,
        ...viewport.getViewReference(),
      },
      data: { handles: { points } },
    } as never);
    annotation.state.addAnnotation(length as never, viewport.element);
    engine.render();
    const line = () => viewport.element.querySelector('svg line');
    const endOf = () => Number(line()?.getAttribute('x2'));
    await expect.poll(endOf).toBeGreaterThan(0);
    await rest();
    const before = endOf();

    // As an application does that stores no change of its own.
    (
      length as never as { data: { handles: { points: number[][] } } }
    ).data.handles.points[1][0] = 24;
    engine.render();
    await rest();
    expect(endOf()).toBeGreaterThan(before + 20);
  });

  test('draws a CPU pane once at a resize, and leaves out one without a size', async () => {
    const [pane, hidden] = [
      await openPane('pane', CPU),
      await openPane('hidden', CPU),
    ];

    pane.viewport.element.style.width = '260px';
    hidden.viewport.element.style.display = 'none';
    engine.resize(true, true);
    // The new size cleared the canvas, so the pane draws before the browser paints.
    expect(pane.draws()).toBe(1);
    // The next frame is the one that a second draw would come in. The draw of
    // a view at rest can follow soon after it.
    await frame();
    expect(pane.draws()).toBe(0);

    hidden.draws();
    engine.render();
    await rest();
    expect(pane.draws()).toBeGreaterThan(0);
    expect(hidden.draws()).toBe(0);

    hidden.viewport.element.style.display = '';
    engine.render();
    await rest();
    expect(hidden.draws()).toBeGreaterThan(0);
  });

  test('draws no CPU pane that was closed, by the application or by a listener', async () => {
    const [first, second] = [
      await openPane('first', CPU),
      await openPane('second', CPU),
    ];

    engine.render();
    engine.disableElement('second');
    await rest();
    expect(first.draws()).toBe(1);
    expect(second.draws()).toBe(0);

    // Both panes behind the first one are in the frame already.
    const [third, fourth] = [
      await openPane('third', CPU),
      await openPane('fourth', CPU),
    ];
    let close = () => engine.disableElement('third');
    first.draws();
    first.viewport.element.addEventListener(Events.IMAGE_RENDERED, () =>
      close()
    );
    engine.render();
    await rest();
    expect(third.draws()).toBe(0);
    expect(fourth.draws()).toBe(1);

    first.draws();
    close = () => engine.destroy();
    engine.render();
    await rest();
    expect(engine.hasBeenDestroyed).toBe(true);
    expect(first.draws()).toBe(1);
    expect(fourth.draws()).toBe(0);
  });

  test('waits with a CPU pane while its stack loads the image of its mount', async () => {
    stack.hold(5);
    const opening = openPane('pane', CPU, { initialImageIdIndex: 5 });

    await wait(50);
    engine.render();
    await rest();
    stack.release(5);
    const pane = await opening;

    expect(pane.viewport.getCurrentImageId()).toBe(stack.imageIds[5]);
    engine.render();
    await rest();
    expect(pane.draws()).toBe(1);
  });
});
