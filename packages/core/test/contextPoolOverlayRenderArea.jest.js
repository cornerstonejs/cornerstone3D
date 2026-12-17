import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import { getVolume3DInteractivePresentSize } from '../src/RenderingEngine/helpers/volume3DTargetFps';

jest.mock('../src/RenderingEngine/helpers/volume3DTargetFps', () => ({
  ...jest.requireActual('../src/RenderingEngine/helpers/volume3DTargetFps'),
  getVolume3DInteractivePresentSize: jest.fn(),
}));

function createRenderer() {
  const state = { area: [0, 0, 1, 1], draw: true };
  return {
    state,
    setViewport: (...area) => {
      state.area = area;
    },
    setDraw: (draw) => {
      state.draw = draw;
    },
  };
}

it('draws the overlays of a viewport in the render area of the viewport, at reduced and at full resolution', () => {
  const renderers = {
    volume: createRenderer(),
    'volume::overlay': createRenderer(),
    other: createRenderer(),
    'other::overlay': createRenderer(),
  };
  let drawn;
  const context = {
    getRenderer: (id) => renderers[id],
    getRenderers: () =>
      Object.entries(renderers).map(([id, renderer]) => ({ id, renderer })),
    getRenderWindow: () => ({
      getViews: () => [{ getRenderPasses: () => null }],
      render: () => {
        drawn = Object.fromEntries(
          Object.entries(renderers)
            .filter(([, { state }]) => state.draw)
            .map(([id, { state }]) => [id, state.area])
        );
      },
    }),
    getOpenGLRenderWindow: () => ({
      get3DContext: () => ({ canvas: {}, isContextLost: () => false }),
    }),
  };
  const engine = Object.create(ContextPoolRenderingEngine.prototype);
  engine._viewports = new Map();
  engine.contextPool = {
    getContextIndexForViewport: () => 0,
    getMaxSizeForContext: () => ({ width: 1000, height: 1000 }),
  };
  engine._resizeOffScreenCanvasForViewport = jest.fn();
  engine._copyToOnscreenCanvas = jest.fn();
  const viewport = {
    id: 'volume',
    getUseCustomRenderingPipeline: () => false,
    canvas: { clientWidth: 800, clientHeight: 600 },
    sWidth: 800,
    sHeight: 600,
  };

  getVolume3DInteractivePresentSize.mockReturnValue({
    renderWidth: 400,
    renderHeight: 300,
    scale: 0.5,
  });
  engine._renderViewportWithContext(viewport, context, {});
  expect(drawn).toEqual({
    volume: [0, 0, 0.4, 0.3],
    'volume::overlay': [0, 0, 0.4, 0.3],
  });

  getVolume3DInteractivePresentSize.mockReturnValue(null);
  engine._renderViewportWithContext(viewport, context, {});
  expect(drawn).toEqual({
    volume: [0, 0, 0.8, 0.6],
    'volume::overlay': [0, 0, 0.8, 0.6],
  });
});
