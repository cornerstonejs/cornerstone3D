import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  eventTarget,
  getConfiguration,
  getRenderingEngines,
  imageLoader,
  init,
  RenderingEngine,
  retryGpu,
  setRenderBackend,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  greyAt,
  registerHeldImageStack,
  type HeldImageStack,
} from './harness/heldImageStack';
import { wait } from './harness/wait';

// #2892: a shader that the driver does not compile, while the WebGL context
// works. vtk.js then throws in the draw ("isAttributeUsed" of null).

const { Events, RenderBackends, RenderingEngineModeEnum, ViewportType } = Enums;
const GREY = 180;
/** The red of the colour image. WebGL and the canvas round it to 200 or 201. */
const isRed = (value: number) => Math.abs(value - 200) <= 1;

let stacks: HeldImageStack[] = [];
let elements: HTMLDivElement[] = [];
let rendering: { engineMode: unknown; contexts: number };
let errors: { viewportId: string; error: Error }[] = [];
const onError = (event: Event) => errors.push((event as CustomEvent).detail);

/** What the driver does with a shader, and how many vtk.js asked for. */
const shaders = {
  compile: 'works' as 'works' | 'fails' | 'losesContext',
  count: 0,
  context: undefined as WEBGL_lose_context | undefined,
};

/** vtk.js keeps the functions of a context, so this runs before its first use. */
function watchShaders() {
  const { prototype } = WebGL2RenderingContext;
  const read = prototype.getShaderParameter;

  Object.assign(shaders, { compile: 'works', count: 0, context: undefined });
  vi.spyOn(prototype, 'getShaderParameter').mockImplementation(
    function (shader, name) {
      shaders.count++;

      if (shaders.compile === 'losesContext') {
        shaders.context ??= this.getExtension('WEBGL_lose_context');
        shaders.context.loseContext();
      }

      return shaders.compile === 'works'
        ? read.call(this, shader, name)
        : false;
    }
  );
}

beforeEach(() => {
  init();
  watchShaders();

  const { renderingEngineMode, webGlContextCount } =
    getConfiguration().rendering;

  rendering = { engineMode: renderingEngineMode, contexts: webGlContextCount };
  // Both panes draw through one context.
  getConfiguration().rendering.webGlContextCount = 1;
  errors = [];
  eventTarget.addEventListener(Events.RENDER_PATH_ERROR, onError);
  // The shader of a colour image is not the one of a grey image, which the
  // tiled engine has compiled for the first pane by then.
  stacks = [
    registerHeldImageStack({ name: 'grey', value: () => GREY }),
    registerHeldImageStack({ name: 'colour', colour: () => [200, 100, 50] }),
  ];
  displaySetRegistry.add('grey', { imageIds: stacks[0].imageIds });
  displaySetRegistry.add('colour', { imageIds: stacks[1].imageIds });
});

afterEach(() => {
  vi.restoreAllMocks();
  eventTarget.removeEventListener(Events.RENDER_PATH_ERROR, onError);
  getRenderingEngines().forEach((engine) => engine.destroy());
  setRenderBackend(RenderBackends.Auto);
  Object.assign(getConfiguration().rendering, {
    renderingEngineMode: rendering.engineMode,
    webGlContextCount: rendering.contexts,
  });
  cache.purgeCache();
  stacks.forEach((stack) => stack.unregister());
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  elements.forEach((element) => element.remove());
  elements = [];
});

function addPane(engine: RenderingEngine, viewportId: string): PlanarViewport {
  const element = document.createElement('div');

  element.style.cssText = 'width:120px;height:120px';
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type: ViewportType.PLANAR, element });

  return engine.getViewport<PlanarViewport>(viewportId);
}

const drawOf = (viewport: PlanarViewport) => {
  const [{ draw, reason }] = viewport.getRenderPlan();

  return { draw, reason };
};

describe.each([
  RenderingEngineModeEnum.ContextPool,
  RenderingEngineModeEnum.Tiled,
])('a shader that does not compile, on the %s engine', (mode) => {
  test('moves that pane to the canvas, reports it once and leaves the other pane on WebGL', async () => {
    getConfiguration().rendering.renderingEngineMode = mode;

    const engine = new RenderingEngine('failing');
    const works = addPane(engine, 'works');
    const fails = addPane(engine, 'fails');

    await works.setDisplaySets({ displaySetId: 'grey' });
    await expect.poll(() => greyAt(works)).toBe(GREY);

    shaders.compile = 'fails';

    await fails.setDisplaySets({ displaySetId: 'colour' });
    await expect.poll(() => isRed(greyAt(fails))).toBe(true);

    expect(drawOf(fails)).toEqual({ draw: 'canvas', reason: undefined });
    expect(drawOf(works)).toEqual({ draw: 'webgl', reason: undefined });
    expect(errors.map(({ viewportId }) => viewportId)).toEqual(['fails']);
    expect(errors[0].error.message).toContain('isAttributeUsed');

    // Nothing compiles the shader again, and the first pane still draws.
    shaders.count = 0;
    await fails.setImageIdIndex(3);
    works.setDisplaySetAppearance('grey', {
      voiRange: { lower: 0, upper: 360 },
    });
    await expect.poll(() => greyAt(works)).toBeLessThan(GREY - 20);
    engine.render();
    await wait(200);

    expect(shaders.count).toBe(0);
    expect(errors).toHaveLength(1);
    expect(isRed(greyAt(fails))).toBe(true);

    // The GPU works again.
    shaders.compile = 'works';
    retryGpu();
    await expect.poll(() => drawOf(fails).draw).toBe('webgl');
    await wait(100);

    expect(isRed(greyAt(fails))).toBe(true);
    expect(fails.viewportStatus).toBe(Enums.ViewportStatus.RENDERED);
    expect(errors).toHaveLength(1);
  });

  test('keeps a pinned GPU backend, reports the error once and does not loop', async () => {
    getConfiguration().rendering.renderingEngineMode = mode;

    const engine = new RenderingEngine('pinned');
    const pane = addPane(engine, 'pinned-pane');
    shaders.compile = 'fails';

    await pane.setDisplaySets({
      displaySetId: 'grey',
      options: { renderBackend: RenderBackends.GPU },
    });
    await expect.poll(() => errors.length).toBe(1);
    await wait(100);
    shaders.count = 0;
    await wait(200);

    expect(shaders.count).toBe(0);
    expect(drawOf(pane).draw).toBe('webgl');

    // The next request tries again, without a second report.
    engine.render();
    await wait(100);

    expect(shaders.count).toBeGreaterThan(0);
    expect(errors).toHaveLength(1);

    shaders.compile = 'works';
    engine.render();
    await expect.poll(() => greyAt(pane)).toBe(GREY);
  });

  test('draws both panes with WebGL again after a context that was lost while a shader compiled', async () => {
    getConfiguration().rendering.renderingEngineMode = mode;

    const engine = new RenderingEngine('losing');
    const first = addPane(engine, 'first');
    const second = addPane(engine, 'second');

    await first.setDisplaySets({ displaySetId: 'grey' });
    await expect.poll(() => greyAt(first)).toBe(GREY);

    const lost = new Promise((resolve) =>
      eventTarget.addEventListenerOnce(Events.WEBGL_CONTEXT_LOST, resolve)
    );

    shaders.compile = 'losesContext';
    await second.setDisplaySets({ displaySetId: 'colour' });
    await lost;
    shaders.compile = 'works';
    // The browser restores a context only after its loss was handled.
    await wait(50);
    shaders.context.restoreContext();

    await expect.poll(() => isRed(greyAt(second))).toBe(true);
    first.setDisplaySetAppearance('grey', {
      voiRange: { lower: 0, upper: 360 },
    });
    await expect.poll(() => greyAt(first)).toBeLessThan(GREY - 20);
    expect([first, second].map((pane) => drawOf(pane).draw)).toEqual([
      'webgl',
      'webgl',
    ]);
  });
});
