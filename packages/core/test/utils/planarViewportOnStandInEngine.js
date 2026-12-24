import PlanarViewport from '../../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import renderingEngineCache from '../../src/RenderingEngine/renderingEngineCache';
import uuidv4 from '../../src/utilities/uuidv4';

/**
 * Makes a direct planar viewport on a stand-in rendering engine. A real
 * rendering engine needs WebGL for a planar viewport, which jsdom lacks; the
 * CPU render paths draw without it. `destroy` of the stand-in engine destroys
 * the viewport. `ViewportClass` is a class that extends the planar viewport.
 */
export function createPlanarViewportOnStandInEngine(
  element,
  viewportId,
  {
    canvas = document.createElement('canvas'),
    defaultOptions = {},
    ViewportClass = PlanarViewport,
  } = {}
) {
  const renderer = {
    getActiveCamera: () => ({ setParallelProjection() {} }),
    computeVisiblePropBounds: () => [1, -1, 1, -1, 1, -1],
    getViewProps: () => [],
  };
  let viewport;
  const renderingEngine = {
    id: uuidv4(),
    getRenderer: () => renderer,
    getViewports: () => (viewport ? [viewport] : []),
    getViewport: (id) => (viewport?.id === id ? viewport : undefined),
    renderViewport() {},
    destroy() {
      viewport.destroy();
      renderingEngineCache.delete(renderingEngine.id);
    },
  };

  renderingEngineCache.set(renderingEngine);
  viewport = new ViewportClass({
    id: viewportId,
    element,
    renderingEngineId: renderingEngine.id,
    canvas,
    sWidth: element.clientWidth,
    sHeight: element.clientHeight,
    defaultOptions,
  });

  return { renderingEngine, viewport };
}
