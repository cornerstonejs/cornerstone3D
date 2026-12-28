import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import vtkRenderWindow from '@kitware/vtk.js/Rendering/Core/RenderWindow';
import vtkOpenGLRenderWindow from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow';
import vtkCubeSource from '@kitware/vtk.js/Filters/Sources/CubeSource';
import { vtkOrientationControllerWidget } from '../src/utilities/vtkjs/OrientationControllerWidget';

// The viewports of an engine share one canvas, which can be larger than a
// viewport, or smaller than one that is not drawn now. A click has to find the
// same face of the orientation controller in all of them.

/** A viewport of 200 x 100 pixels, in a shared canvas of this size. */
function openViewport(canvasWidth, canvasHeight) {
  const region = [0, 0, 200 / canvasWidth, 100 / canvasHeight];
  const renderer = vtkRenderer.newInstance({ viewport: region });
  const renderWindow = vtkRenderWindow.newInstance();
  const view = vtkOpenGLRenderWindow.newInstance();
  const canvas = document.createElement('canvas');
  const camera = renderer.getActiveCamera();
  const overlays = {};

  renderWindow.addRenderer(renderer);
  renderWindow.addView(view);
  view.setSize(canvasWidth, canvasHeight);
  canvas.width = 200;
  canvas.height = 100;
  // The viewport is 20 mm wide and 10 mm high.
  camera.setParallelProjection(true);
  camera.setPosition(0, 0, 10);
  camera.setFocalPoint(0, 0, 0);
  camera.setViewUp(0, 1, 0);
  camera.setParallelScale(5);
  camera.setClippingRange(1, 20);

  const engine = {
    getRenderer: () => renderer,
    getOffscreenMultiRenderWindow: () => ({
      getRenderWindow: () => renderWindow,
      addRenderer: ({ id, viewport }) => {
        overlays[id] = vtkRenderer.newInstance({ viewport });
        renderWindow.addRenderer(overlays[id]);
      },
      getRenderer: (id) => overlays[id],
      removeRenderer: () => {},
      isDeleted: () => false,
    }),
  };

  return {
    id: 'viewport',
    canvas,
    getCanvas: () => canvas,
    getRenderer: () => renderer,
    getRenderingEngine: () => engine,
  };
}

/** A box of 2 mm with its middle at 6, -3, as in the corner at the bottom right. */
function createBox() {
  const mapper = vtkMapper.newInstance();
  const actor = vtkActor.newInstance();

  mapper.setInputConnection(
    vtkCubeSource
      .newInstance({ xLength: 2, yLength: 2, zLength: 2, center: [6, -3, 0] })
      .getOutputPort()
  );
  actor.setMapper(mapper);

  return actor;
}

it.each([
  ['as large as the viewport', 200, 100],
  ['larger', 800, 300],
  ['smaller', 50, 80],
])(
  'a click finds the controller in a shared canvas that is %s',
  (_name, ...size) => {
    const viewport = openViewport(...size);
    const element = document.createElement('div');
    const widget = new vtkOrientationControllerWidget();
    const box = createBox();
    const finds = (clientX, clientY) =>
      widget.pickAtPosition(
        { clientX, clientY },
        viewport.id,
        viewport,
        element,
        [box]
      )?.pickedActor === box;

    widget.addActorsToViewport(viewport.id, viewport, [box]);
    widget.setupPicker(viewport.id, [box]);

    // The box covers the pixels 150 to 170 across and 70 to 90 down.
    expect([finds(152, 72), finds(160, 80), finds(168, 88)]).toEqual([
      true,
      true,
      true,
    ]);
    expect([
      finds(148, 80),
      finds(172, 80),
      finds(160, 68),
      finds(160, 92),
      finds(40, 20),
      finds(100, 50),
    ]).toEqual([false, false, false, false, false, false]);
    widget.cleanup();
  }
);
