import {
  describe,
  it,
  expect,
  jest,
  beforeEach,
  afterEach,
} from '@jest/globals';
import { Events, ViewportType } from '../src/enums';
import { init, resetInitialization } from '../src/init';
import eventTarget from '../src/eventTarget';
import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import TiledRenderingEngine from '../src/RenderingEngine/TiledRenderingEngine';
import { create2DStandIn, createWebGL2StandIn } from './utils/webglStandIn';

/**
 * #2970: a viewport stayed in `needsRender`, and no frame drew it, after the
 * draw of another viewport threw, or after a request that came while a frame
 * was drawn. #2892: the draw of a viewport throws while its WebGL context
 * works, as when a shader does not compile.
 */

jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRenderingCapabilities: () => ({
    webgl: true,
    maxTextureSize: 4096,
    max3DTextureSize: 2048,
    renderer: 'WebGL 2.0 stand-in',
    softwareRasterizer: false,
    webglCanvasCopy: true,
    norm16: true,
    norm16Linear: true,
    float: true,
    floatLinear: true,
    halfFloat: true,
    halfFloatLinear: true,
  }),
}));

const SIZE = 64;
const IDS = ['a', 'b', 'c'];
let engine;
let errors;
let uncaught;
const onError = ({ detail }) => errors.push(detail);
const onUncaught = ({ error }) => uncaught.push(error);

async function frames(count) {
  for (let frame = 0; frame < count; frame++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

beforeEach(() => {
  errors = [];
  uncaught = [];
  window.addEventListener('error', onUncaught);
  eventTarget.addEventListener(Events.RENDER_PATH_ERROR, onError);
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (type) {
      return type === '2d'
        ? (this.standIn2D ||= create2DStandIn(this))
        : (this.standInGL ||= createWebGL2StandIn(this));
    });
  ['clientWidth', 'clientHeight'].forEach((key) =>
    jest
      .spyOn(HTMLCanvasElement.prototype, key, 'get')
      .mockImplementation(() => SIZE)
  );
  resetInitialization();
  init();
});

afterEach(() => {
  engine.destroy();
  window.removeEventListener('error', onUncaught);
  eventTarget.removeEventListener(Events.RENDER_PATH_ERROR, onError);
  expect(uncaught).toEqual([]);
  document.body.innerHTML = '';
  jest.restoreAllMocks();
  resetInitialization();
});

function createElement() {
  const element = document.createElement('div');

  ['offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight'].forEach(
    (key) => Object.defineProperty(element, key, { value: SIZE })
  );
  element.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: SIZE,
    bottom: SIZE,
    width: SIZE,
    height: SIZE,
  });
  document.body.appendChild(element);

  return element;
}

/**
 * An engine with three viewports, after the frames of its set up.
 *
 * @returns `drawn`, the id of each viewport that a frame draws, in order, and
 *   `during`, what a test runs inside the draw of a viewport, by id
 */
async function createEngine(Engine) {
  const drawn = [];
  const during = {};

  engine = new Engine(`draw-errors-${Engine.name}`);
  engine.setViewports(
    IDS.map((viewportId) => ({
      viewportId,
      type: ViewportType.PLANAR,
      element: createElement(),
    }))
  );
  await frames(2);

  const draw = engine.renderViewportUsingCustomOrVtkPipeline.bind(engine);

  engine.renderViewportUsingCustomOrVtkPipeline = (viewport) => {
    drawn.push(viewport.id);
    during[viewport.id]?.();

    return draw(viewport);
  };

  return { drawn, during };
}

const fail = () => {
  throw new Error('no program');
};

describe.each([
  ['the context pool engine', ContextPoolRenderingEngine],
  ['the tiled engine', TiledRenderingEngine],
])('A frame of %s', (_name, Engine) => {
  it('draws the other viewports when the draw of one throws, and reports that error once', async () => {
    const { drawn, during } = await createEngine(Engine);
    const rendered = [];

    engine.registerAfterRenderTask((ids) => rendered.push([...ids]));
    during.b = fail;
    engine.render();
    await frames(4);

    // The failed draw asks for no frame of its own.
    expect(drawn).toEqual(['a', 'b', 'c']);
    expect(rendered).toEqual([['a', 'c']]);
    expect(engine.getViewport('a').drawCount).toBeGreaterThan(
      engine.getViewport('b').drawCount
    );

    engine.render();
    await frames(2);

    expect(drawn).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
    expect(errors).toEqual([
      {
        renderingEngineId: engine.id,
        viewportId: 'b',
        error: new Error('no program'),
      },
    ]);
  });

  it('draws a viewport again once its draw works, and reports a later failure', async () => {
    const { during } = await createEngine(Engine);
    const { drawCount } = engine.getViewport('b');

    during.b = fail;
    engine.renderViewport('b');
    await frames(1);
    during.b = undefined;
    engine.renderViewport('b');
    await frames(1);

    expect(engine.getViewport('b').drawCount).toBe(drawCount + 1);
    expect(errors).toHaveLength(1);

    during.b = fail;
    engine.renderViewport('b');
    await frames(1);

    expect(errors).toHaveLength(2);
  });

  it('draws a viewport that is asked for after its draw in the same frame in the next frame', async () => {
    const { drawn, during } = await createEngine(Engine);

    during.c = () => {
      during.c = undefined;
      engine.renderViewport('a');
    };
    engine.render();
    await frames(4);

    expect(drawn).toEqual(['a', 'b', 'c', 'a']);
  });

  it('does not loop on a viewport that asks for itself in a draw that throws', async () => {
    const { drawn, during } = await createEngine(Engine);

    during.b = () => {
      engine.renderViewport('b');
      fail();
    };
    engine.renderViewport('b');
    await frames(4);

    expect(drawn).toEqual(['b']);
  });

  it('asks for no frame for a request that names no viewport of the engine', async () => {
    const { drawn, during } = await createEngine(Engine);
    const requested = jest.spyOn(window, 'requestAnimationFrame');

    during.a = () => engine.renderViewport('gone');
    engine.renderViewport('a');
    await frames(3);

    expect(drawn).toEqual(['a']);
    // One for the frame of the engine, and three for the waits of the test.
    expect(requested).toHaveBeenCalledTimes(4);
  });
});

it('asks for no frame while the context of a viewport of the pool is lost', async () => {
  const { drawn, during } = await createEngine(ContextPoolRenderingEngine);

  during.a = () => {
    during.a = undefined;
    jest
      .spyOn(engine, '_isViewportContextLost')
      .mockImplementation(({ id }) => id === 'b');
    engine.renderViewport('b');
  };
  engine.renderViewport('a');
  await frames(1);

  const requested = jest.spyOn(window, 'requestAnimationFrame');

  await frames(3);

  expect(drawn).toEqual(['a']);
  expect(requested).toHaveBeenCalledTimes(3);
});

describe('The draw that the viewports of the tiled engine share', () => {
  it('draws the others by themselves when the renderer of one viewport throws', async () => {
    const { drawn } = await createEngine(TiledRenderingEngine);
    const { offscreenMultiRenderWindow } = engine;
    const drawnTogether = [];

    // The objects of vtk.js are frozen.
    engine.offscreenMultiRenderWindow = {
      ...offscreenMultiRenderWindow,
      getRenderWindow: () => ({
        render: () => {
          const ids = offscreenMultiRenderWindow
            .getRenderers()
            .filter(({ renderer }) => renderer.getDraw())
            .map(({ id }) => id);

          drawnTogether.push(ids);

          if (ids.includes('b')) {
            fail();
          }
        },
      }),
    };

    const before = IDS.map((id) => engine.getViewport(id).drawCount);

    engine.render();
    await frames(3);

    expect(drawnTogether).toEqual([['a', 'b', 'c'], ['a'], ['b'], ['c']]);
    expect(drawn).toEqual(['a', 'c']);
    expect(IDS.map((id) => engine.getViewport(id).drawCount)).toEqual([
      before[0] + 1,
      before[1],
      before[2] + 1,
    ]);
    expect(errors.map(({ viewportId }) => viewportId)).toEqual(['b']);
  });
});
