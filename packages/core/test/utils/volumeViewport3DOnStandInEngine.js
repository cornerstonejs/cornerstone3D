/**
 * A direct 3D viewport for jest tests, with the real render paths and a real
 * vtk.js renderer on a stand-in rendering engine. vtk.js keeps the camera, the
 * actors and the transfer functions without WebGL, which jsdom lacks; only the
 * draw itself is missing, so `renders` counts what the viewport asks for.
 */
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import * as cornerstone3D from '../../src/index';
import renderingEngineCache from '../../src/RenderingEngine/renderingEngineCache';
import VolumeViewport3D from '../../src/RenderingEngine/Viewports/Volume3D/VolumeViewport3D';

const { Enums, geometryLoader, init, utilities } = cornerstone3D;

/** Gives an element or a canvas a size, which jsdom does not lay out. */
export function setSize(node, width, height) {
  for (const [name, value] of [
    ['clientWidth', width],
    ['clientHeight', height],
    ['offsetWidth', width],
    ['offsetHeight', height],
  ]) {
    Object.defineProperty(node, name, { value, configurable: true });
  }

  node.getBoundingClientRect = () => ({ width, height });

  // An engine gives a canvas the pixels of its box when it draws on it.
  if (node instanceof HTMLCanvasElement && width && height) {
    node.width = width;
    node.height = height;
  }
}

/**
 * Makes a 3D viewport of `width` by `height` pixels, of the class
 * `ViewportClass` when an application extends it.
 *
 * @returns the viewport, its stand-in engine with the count of the renders
 *   that it was asked for, and `destroy`, which removes both
 */
export function createVolumeViewport3D(
  viewportId,
  {
    width = 100,
    height = 100,
    defaultOptions = {},
    dataProvider,
    ViewportClass = VolumeViewport3D,
  } = {}
) {
  window.devicePixelRatio = 1;
  init({});

  const element = document.createElement('div');
  const canvas = document.createElement('canvas');

  document.body.appendChild(element);
  setSize(element, width, height);
  setSize(canvas, width, height);

  const renderer = vtkRenderer.newInstance();
  let viewport;
  const renderingEngine = {
    id: utilities.uuidv4(),
    renders: 0,
    getRenderer: () => renderer,
    getViewports: () => (viewport ? [viewport] : []),
    getViewport: () => viewport,
    renderViewport() {
      renderingEngine.renders += 1;
    },
    renderViewports() {
      renderingEngine.renders += 1;
    },
  };

  renderingEngineCache.set(renderingEngine);
  viewport = new ViewportClass({
    id: viewportId,
    element,
    renderingEngineId: renderingEngine.id,
    canvas,
    sWidth: width,
    sHeight: height,
    defaultOptions,
    dataProvider,
  });

  return {
    viewport,
    renderingEngine,
    /** Gives the pane another size, as a rendering engine does at a resize. */
    resizeTo(nextWidth, nextHeight) {
      setSize(element, nextWidth, nextHeight);
      setSize(canvas, nextWidth, nextHeight);
      viewport.sWidth = nextWidth;
      viewport.sHeight = nextHeight;
      viewport.resize();
    },
    destroy() {
      viewport.destroy();
      renderingEngineCache.delete(renderingEngine.id);
      element.remove();
    },
  };
}

/** Caches a surface of one triangle for each three points, as a geometry. */
export function createSurface(
  geometryId,
  points,
  { color = [255, 0, 0], frameOfReferenceUID = 'cpuPlanarFrame' } = {}
) {
  const polys = [];

  for (let point = 0; point < points.length; point += 3) {
    polys.push(3, point, point + 1, point + 2);
  }

  return geometryLoader.createAndCacheGeometry(geometryId, {
    type: Enums.GeometryType.SURFACE,
    geometryData: {
      id: geometryId,
      color,
      frameOfReferenceUID,
      points: points.flat(),
      polys,
    },
  });
}
