import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import { vtkOrientationControllerWidget } from '../src/utilities/vtkjs/OrientationControllerWidget';

function createViewport() {
  const mainRenderer = vtkRenderer.newInstance();
  const renderers = { vp: mainRenderer };
  const state = { deleted: false };
  const multiRenderWindow = {
    getRenderWindow: () => ({ getNumberOfLayers: () => 2 }),
    addRenderer: ({ id, viewport }) => {
      renderers[id] = vtkRenderer.newInstance({ viewport });
    },
    getRenderer: (id) => renderers[id],
    removeRenderer: (id) => {
      if (state.deleted) {
        throw new Error('removed from a deleted render window');
      }
      delete renderers[id];
    },
    isDeleted: () => state.deleted,
  };
  const viewport = {
    id: 'vp',
    getRenderingEngine: () => ({
      getOffscreenMultiRenderWindow: () => multiRenderWindow,
      getRenderer: (id) => renderers[id],
    }),
  };
  return { viewport, renderers, mainRenderer, state };
}

it('registers its overlay renderer with the engine, and removes it', () => {
  const { viewport, renderers, mainRenderer, state } = createViewport();
  const widget = new vtkOrientationControllerWidget();

  widget.addActorsToViewport('vp', viewport, []);
  const overlayId = Object.keys(renderers).find((id) => id !== 'vp');
  expect(overlayId).toMatch(/^vp::orientation-controller-/);
  const overlay = renderers[overlayId];
  expect(overlay.getActiveCamera()).toBe(mainRenderer.getActiveCamera());
  expect(overlay.getLayer()).toBe(1);

  widget.removeActorsFromViewport('vp', viewport);
  expect(Object.keys(renderers)).toEqual(['vp']);

  widget.addActorsToViewport('vp', viewport, []);
  state.deleted = true;
  expect(() => widget.cleanup()).not.toThrow();
});

it('keeps a separate overlay renderer for each widget on one viewport', () => {
  const { viewport, renderers } = createViewport();
  const widgets = [
    new vtkOrientationControllerWidget(),
    new vtkOrientationControllerWidget(),
  ];

  widgets.forEach((widget) => widget.addActorsToViewport('vp', viewport, []));
  expect(Object.keys(renderers)).toHaveLength(3);

  widgets.forEach((widget) => widget.cleanup());
  expect(Object.keys(renderers)).toEqual(['vp']);
});
