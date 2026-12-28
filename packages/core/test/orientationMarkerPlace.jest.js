import vtkOrientationMarkerWidget from '@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget';
import vtkCubeSource from '@kitware/vtk.js/Filters/Sources/CubeSource';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import vtkRenderWindowInteractor from '@kitware/vtk.js/Rendering/Core/RenderWindowInteractor';
import { ViewportType } from '../src/enums';
import { init, resetInitialization } from '../src/init';
import ContextPoolRenderingEngine from '../src/RenderingEngine/ContextPoolRenderingEngine';
import {
  getGpuMemoryByKind,
  RENDER_BUFFER_BYTES_PER_PIXEL,
} from '../src/utilities/gpuMemoryLedger';
import { getVolume3DInteractivePresentSize as presentSize } from '../src/RenderingEngine/helpers/volume3DTargetFps';
import { create2DStandIn, createWebGL2StandIn } from './utils/webglStandIn';

/**
 * The viewports of an engine draw into one canvas, which is as large as the
 * largest of them. The orientation marker of vtk.js knows its place as a part of
 * this canvas. This is the real engine with the real marker, on a stand-in for
 * WebGL that notes where something is drawn.
 */

jest.mock('../src/RenderingEngine/helpers/volume3DTargetFps', () => ({
  ...jest.requireActual('../src/RenderingEngine/helpers/volume3DTargetFps'),
  getVolume3DInteractivePresentSize: jest.fn(),
}));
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

/** The size of each pane in CSS pixels. jsdom lays nothing out. */
const sizes = new Map();
const sizeOf = (element) => sizes.get(element.closest('.pane')) ?? [0, 0];
let animationFrames = [];
let glCalls;
let engine;

beforeEach(() => {
  presentSize.mockReset();
  window.devicePixelRatio = 1;
  glCalls = {};
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(function (type) {
      if (type !== '2d') {
        return (this.standInGL ??= createWebGL2StandIn(this, glCalls));
      }

      if (!this.standIn2D) {
        this.standIn2D = create2DStandIn(this);
        // The engine looks whether its copy of the WebGL canvas arrived.
        this.standIn2D.getImageData = () => ({ data: [0, 0, 0, 255] });
      }

      return this.standIn2D;
    });
  jest
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(function () {
      const [width, height] = sizeOf(this);

      return { x: 0, y: 0, left: 0, top: 0, width, height };
    });
  ['clientWidth', 'clientHeight'].forEach((side, index) =>
    jest
      .spyOn(HTMLCanvasElement.prototype, side, 'get')
      .mockImplementation(function () {
        return sizeOf(this)[index];
      })
  );
  jest
    .spyOn(window, 'requestAnimationFrame')
    .mockImplementation((callback) => animationFrames.push(callback));
  resetInitialization();
  init();
  engine = new ContextPoolRenderingEngine('engine');
});

afterEach(() => {
  engine.destroy();
  sizes.clear();
  animationFrames = [];
  document.body.innerHTML = '';
  delete globalThis.ResizeObserver;
  jest.restoreAllMocks();
  resetInitialization();
});

const sharedWindow = () => engine.contextPool.getContextByIndex(0).context;
const canvasSize = () => {
  const { width, height } = sharedWindow().getOpenGLRenderWindow().getCanvas();

  return [width, height];
};

function addPane(name, size, type = ViewportType.PLANAR) {
  const element = document.createElement('div');

  element.className = 'pane';
  sizes.set(element, size);
  document.body.appendChild(element);
  engine.enableElement({
    viewportId: name,
    type,
    element,
  });
}

/** Adds the marker to a drawn viewport, as the OrientationMarkerTool does. */
function addMarker(name, options = {}) {
  draw(name);

  const viewport = engine.getViewport(name);
  const actor = vtkActor.newInstance();
  const mapper = vtkMapper.newInstance();

  mapper.setInputConnection(vtkCubeSource.newInstance().getOutputPort());
  actor.setMapper(mapper);

  const widget = vtkOrientationMarkerWidget.newInstance({
    actor,
    interactor: sharedWindow().getRenderWindow().getInteractor(),
    parentRenderer: viewport.getRenderer(),
    viewportCorner: vtkOrientationMarkerWidget.Corners.BOTTOM_RIGHT,
    viewportSize: 0.15,
    ...options,
  });

  widget.setEnabled(true);
  viewport.addWidget(`marker ${viewport.getWidgets().length}`, widget);

  return widget;
}

/**
 * Draws a viewport, and gives the pixels that its marker covers: the left and
 * the lower edge, the width and the height.
 */
function draw(name) {
  glCalls.viewport = [];
  engine.renderViewport(name);
  animationFrames.splice(0).forEach((callback) => callback());

  // The viewport draws first, and its marker over it.
  return glCalls.viewport.at(-1);
}

describe('the orientation marker', () => {
  it('stays in its corner when a larger viewport comes', () => {
    addPane('small', [300, 200]);
    addMarker('small', { minPixelSize: 50 });

    expect(draw('small')).toEqual([250, 0, 50, 50]);
    addPane('large', [1200, 900]);
    expect(draw('small')).toEqual([250, 0, 50, 50]);
    engine.disableElement('large');
    expect(draw('small')).toEqual([250, 0, 50, 50]);
  });

  it.each([
    [742, 710, 1536, 1024],
    // A size of the marker with half a pixel: a rounded place would move it.
    [670, 710, 1427, 1313],
    [730, 1030, 1800, 1400],
  ])(
    'has the same place as before, in a viewport of %i x %i, after one of %i x %i came and went',
    (width, height, ...large) => {
      addPane('small', [width, height]);

      const first = addMarker('small', { minPixelSize: 100 });
      const pixels = draw('small');
      const place = [...first.getRenderer().getViewport()];
      const side = 0.15 * Math.min(width, height);

      // vtk.js rounds when it draws. The place itself keeps its parts of a pixel.
      expect(place[0] * width).toBeCloseTo(width - side, 8);
      expect(place[3] * height).toBeCloseTo(side, 8);
      expect(pixels).toEqual([
        Math.round(width - side),
        0,
        width - Math.round(width - side),
        Math.round(side),
      ]);
      addPane('large', large);
      draw('small');
      engine.disableElement('large');
      expect(draw('small')).toEqual(pixels);
      expect([...first.getRenderer().getViewport()]).toEqual(place);

      // Also a marker that was made while the larger one was open. The viewport
      // still keeps the first one, as when the tool is turned off and on.
      first.setEnabled(false);
      first.delete();
      addPane('large', large);

      const second = addMarker('small', { minPixelSize: 100 });

      draw('small');
      engine.disableElement('large');
      expect(draw('small')).toEqual(pixels);
      expect([...second.getRenderer().getViewport()]).toEqual(place);
    }
  );

  it('is placed again when its viewport gets another size or pixel ratio', () => {
    addPane('large', [512, 384]);
    addPane('small', [192, 122]);
    addMarker('small', {
      viewportSize: 0.25,
      minPixelSize: 5,
      maxPixelSize: 150,
    });

    // A quarter of the height, 30.5 pixels, up to the right edge.
    expect(draw('small')).toEqual([162, 0, 30, 31]);

    window.devicePixelRatio = 1.25;
    engine.resize(true, true);
    // 240 x 153 pixels, and a marker of 38.25.
    expect(draw('small')).toEqual([202, 0, 38, 38]);

    sizes.set(engine.getViewport('small').element, [400, 240]);
    engine.resize(true, true);
    // 500 x 300 pixels, and a marker of 75.
    expect(draw('small')).toEqual([425, 0, 75, 75]);
  });
});

describe('a place that an application gives the marker', () => {
  const OWN = [0.15, 0.25, 0.35, 0.5];

  it('stays while no size changes', () => {
    addPane('only', [500, 400]);

    const marker = addMarker('only').getRenderer();

    draw('only');
    marker.setViewport(...OWN);
    expect(draw('only')).toEqual([75, 100, 100, 100]);
    expect(draw('only')).toEqual([75, 100, 100, 100]);
  });

  it('stays at the first draw too', () => {
    addPane('only', [500, 400]);
    addMarker('only')
      .getRenderer()
      .setViewport(...OWN);
    expect(draw('only')).toEqual([75, 100, 100, 100]);
  });

  it('is gone when the canvas gets another size', () => {
    addPane('small', [500, 400]);

    const marker = addMarker('small', { minPixelSize: 60 });

    draw('small');
    marker.getRenderer().setViewport(...OWN);
    addPane('large', [1000, 800]);
    expect(draw('small')).toEqual([440, 0, 60, 60]);
  });
});

it('finds its corner when a larger viewport comes before its first draw', () => {
  addPane('small', [300, 200]);

  const marker = addMarker('small', { minPixelSize: 50 });

  // As the tool does: the marker is placed, and then the viewport gets it.
  marker.updateViewport();
  engine.getViewport('small').addWidget('marker 0', marker);
  addPane('large', [1200, 900]);
  expect(draw('small')).toEqual([250, 0, 50, 50]);
});

it('draws a viewport with a widget of an application that only looks like a marker', () => {
  addPane('only', [500, 400]);

  const viewport = engine.getViewport('only');

  draw('only');
  viewport.addWidget('own', {
    getParentRenderer: () => viewport.getRenderer(),
    getInteractor: () => sharedWindow().getRenderWindow().getInteractor(),
    computeViewport: () => [0.1, 0.15, 0.2, 0.25],
    getRenderer: () => null,
  });
  expect(draw('only')).toEqual([0, 0, 500, 400]);
});

it('leaves a widget of an application where the application put it', () => {
  addPane('large', [600, 400]);
  addPane('small', [300, 200]);

  // Without the renderer of its viewport, a marker does not know its corner.
  const marker = addMarker('small', { parentRenderer: null }).getRenderer();
  const renderer = vtkRenderer.newInstance();

  engine.getViewport('small').addWidget('own', { getRenderer: () => renderer });
  marker.setViewport(0.1, 0.1, 0.2, 0.2);
  renderer.setViewport(0.3, 0.1, 0.4, 0.2);
  draw('small');
  expect([...marker.getViewport()]).toEqual([0.1, 0.1, 0.2, 0.2]);
  expect([...renderer.getViewport()]).toEqual([0.3, 0.1, 0.4, 0.2]);
});

// The marker reads the size of the canvas from its interactor. Without that of
// this window it cannot tell its place, and the viewport still has to draw.
it.each([
  ['no interactor yet', () => undefined],
  ['the interactor of another window', vtkRenderWindowInteractor.newInstance],
])('draws a viewport whose marker has %s', (_name, createInteractor) => {
  addPane('large', [600, 400]);
  addPane('small', [300, 200]);

  const viewport = engine.getViewport('small');
  const marker = vtkOrientationMarkerWidget.newInstance({
    actor: vtkActor.newInstance(),
    interactor: createInteractor(),
    parentRenderer: viewport.getRenderer(),
  });

  viewport.addWidget('marker', marker);
  expect(draw('small')).toEqual([0, 0, 300, 200]);
  expect([...marker.getRenderer().getViewport()]).toEqual([0, 0, 1, 1]);
});

it('leaves the marker where it is in a frame of a drag with fewer pixels', () => {
  addPane('volume', [600, 500], ViewportType.VOLUME_3D);

  const viewport = engine.getViewport('volume');
  const renderer = addMarker('volume').getRenderer();

  draw('volume');

  const place = [...renderer.getViewport()];

  presentSize.mockReturnValue({ renderWidth: 300, renderHeight: 250 });
  draw('volume');
  expect([...viewport.getRenderer().getViewport()]).toEqual([0, 0, 0.5, 0.5]);
  expect([...renderer.getViewport()]).toEqual(place);
});

it('books the memory of the shared canvas before a listener sees its new size, also one that throws', () => {
  addPane('large', [1800, 1400]);
  addPane('small', [200, 100]);

  const booked = () => getGpuMemoryByKind().renderBuffer;
  const needed = () => {
    const [width, height] = canvasSize();

    return width * height * RENDER_BUFFER_BYTES_PER_PIXEL;
  };
  const seen = [];
  const listener = sharedWindow().onResize(() => {
    seen.push([canvasSize(), booked() === needed()]);
    throw new Error('the listener');
  });

  expect(() => engine.disableElement('large')).toThrow('the listener');
  listener.unsubscribe();
  expect(seen).toEqual([[[200, 100], true]]);
  expect(booked()).toBe(needed());
});
