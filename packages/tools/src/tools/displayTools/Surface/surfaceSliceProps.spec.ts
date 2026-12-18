import { Enums, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import {
  addOrUpdateSurfaceSliceProp,
  removeSurfaceSliceProps,
} from './surfaceSliceProps';

/** A closed sphere of radius 8 mm around the origin. */
function createSphere(): Types.ISurface {
  const source = vtkSphereSource.newInstance({
    center: [0, 0, 0],
    radius: 8,
    phiResolution: 24,
    thetaResolution: 24,
  });

  source.update();

  const polyData = source.getOutputData();

  return {
    id: 'sphere',
    points: Array.from(polyData.getPoints().getData()),
    polys: Array.from(polyData.getPolys().getData()),
    segmentIndex: 1,
    color: [255, 0, 0],
    visible: true,
    frameOfReferenceUID: 'frame',
  } as unknown as Types.ISurface;
}

/**
 * A planar viewport that shows the axial slice at `z`, drawn on the GPU or on
 * the CPU, as the surface props read it.
 */
function createViewport(draw: 'webgl' | 'canvas') {
  const renderer = vtkRenderer.newInstance();
  const viewport = {
    id: `slice-props-${draw}`,
    type: 'planar',
    element: document.createElement('div'),
    isDestroyed: false,
    z: 0,
    render: jest.fn(),
    getRenderer: () => renderer,
    getViewReference: () => ({
      cameraFocalPoint: [0, 0, viewport.z] as Types.Point3,
      viewPlaneNormal: [0, 0, 1] as Types.Point3,
    }),
    getSourceDisplaySetId: () => 'ct',
    getRenderPlan: () => [{ displaySetId: 'ct', role: 'source', draw }],
  };

  return viewport;
}

/** The prop of the surface in the renderer of the viewport. */
function propOf(viewport: ReturnType<typeof createViewport>): vtkActor {
  return viewport.getRenderer().getActors()[0] as vtkActor;
}

/** The z of each point of the lines that the prop draws. */
function heightsOf(actor: vtkActor): number[] {
  const points = actor.getMapper().getInputData().getPoints().getData();

  return Array.from(points).filter((_value, i) => i % 3 === 2);
}

const log = utilities.logger.toolsLog.getLogger(
  'tools',
  'displayTools',
  'Surface',
  'surfaceSliceProps'
);

describe('the props of a surface on a planar viewport', () => {
  let viewport: ReturnType<typeof createViewport>;

  afterEach(() => {
    removeSurfaceSliceProps(viewport as never, 'seg-Surface-');
    jest.restoreAllMocks();
  });

  it('draws the viewport again when the cut changes at CAMERA_MODIFIED, which a slice drawn on the CPU fires after its draw', () => {
    viewport = createViewport('canvas');
    addOrUpdateSurfaceSliceProp(
      viewport as never,
      createSphere(),
      'seg-Surface-1'
    );
    viewport.render.mockClear();

    viewport.z = 3;
    viewport.element.dispatchEvent(new Event(Enums.Events.CAMERA_MODIFIED));

    expect(viewport.render).toHaveBeenCalledTimes(1);
    expect(heightsOf(propOf(viewport)).length).toBeGreaterThan(0);
    heightsOf(propOf(viewport)).forEach((z) => expect(z).toBeCloseTo(3, 4));
  });

  it('cuts the new slice at NEW_IMAGE without a render, since the draw of the slice follows, and does not draw again for a camera change that keeps the plane', () => {
    viewport = createViewport('canvas');
    addOrUpdateSurfaceSliceProp(
      viewport as never,
      createSphere(),
      'seg-Surface-1'
    );
    viewport.render.mockClear();

    viewport.z = -2;
    viewport.element.dispatchEvent(new Event(Enums.Events.NEW_IMAGE));

    heightsOf(propOf(viewport)).forEach((z) => expect(z).toBeCloseTo(-2, 4));

    viewport.element.dispatchEvent(new Event(Enums.Events.CAMERA_MODIFIED));

    expect(viewport.render).not.toHaveBeenCalled();
  });

  it('cuts at the plane that the viewport draws, the focal point of its camera, and not at the centre of the nearest slice that the view reference of a turned view gives', () => {
    viewport = createViewport('webgl');
    Object.assign(viewport, {
      getResolvedView: () => ({
        toICamera: () => ({
          focalPoint: [0, 0, viewport.z + 0.4],
          viewPlaneNormal: [0, 0, 1],
        }),
      }),
    });
    viewport.z = 2;
    addOrUpdateSurfaceSliceProp(
      viewport as never,
      createSphere(),
      'seg-Surface-1'
    );

    expect(heightsOf(propOf(viewport)).length).toBeGreaterThan(0);
    heightsOf(propOf(viewport)).forEach((z) => expect(z).toBeCloseTo(2.4, 4));
  });

  it('draws the cut of a surface with renderFullSurface where the slice is drawn on the CPU, and says so once', () => {
    const warn = jest.spyOn(log, 'warn').mockImplementation(() => undefined);

    viewport = createViewport('canvas');
    addOrUpdateSurfaceSliceProp(
      viewport as never,
      createSphere(),
      'seg-Surface-1',
      true
    );
    addOrUpdateSurfaceSliceProp(
      viewport as never,
      createSphere(),
      'seg-Surface-1',
      true
    );

    const data = propOf(viewport).getMapper().getInputData();

    expect(data.getPolys().getNumberOfCells()).toBe(0);
    expect(data.getLines().getNumberOfCells()).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('renderFullSurface');
  });

  it('draws the whole surface with renderFullSurface where the slice is drawn on the GPU', () => {
    viewport = createViewport('webgl');
    addOrUpdateSurfaceSliceProp(
      viewport as never,
      createSphere(),
      'seg-Surface-1',
      true
    );

    const data = propOf(viewport).getMapper().getInputData();

    expect(data.getPolys().getNumberOfCells()).toBeGreaterThan(0);
    expect(data.getLines().getNumberOfCells()).toBe(0);
  });
});
