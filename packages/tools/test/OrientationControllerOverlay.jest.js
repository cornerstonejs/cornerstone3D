import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import { vtkOrientationControllerWidget } from '../src/utilities/vtkjs/OrientationControllerWidget';

it('registers its overlay renderer with the engine, and removes it', () => {
  const mainRenderer = vtkRenderer.newInstance();
  const renderers = { vp: mainRenderer };
  let deleted = false;
  const multiRenderWindow = {
    getRenderWindow: () => ({ getNumberOfLayers: () => 2 }),
    addRenderer: ({ id, viewport }) => {
      renderers[id] = vtkRenderer.newInstance({ viewport });
    },
    getRenderer: (id) => renderers[id],
    removeRenderer: (id) => {
      if (deleted) {
        throw new Error('removed from a deleted render window');
      }
      delete renderers[id];
    },
    isDeleted: () => deleted,
  };
  const viewport = {
    id: 'vp',
    getRenderingEngine: () => ({
      getOffscreenMultiRenderWindow: () => multiRenderWindow,
      getRenderer: (id) => renderers[id],
    }),
  };
  const widget = new vtkOrientationControllerWidget();

  widget.addActorsToViewport('vp', viewport, []);
  const overlay = renderers['vp::orientation-controller'];
  expect(overlay.getActiveCamera()).toBe(mainRenderer.getActiveCamera());
  expect(overlay.getLayer()).toBe(1);

  widget.removeActorsFromViewport('vp', viewport);
  expect(Object.keys(renderers)).toEqual(['vp']);

  widget.addActorsToViewport('vp', viewport, []);
  deleted = true;
  expect(() => widget.cleanup()).not.toThrow();
});
