import { cache, Enums, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import { vec3 } from 'gl-matrix';
import {
  addOrUpdateSurfaceSliceProp,
  removeSurfaceSliceProps,
} from './surfaceSliceProps';
import { surfaceCut } from './surfaceCut';

/** The view normal of an axial view turned by 15° about the y axis. */
const TURNED: Types.Point3 = [
  Math.sin(Math.PI / 12),
  0,
  Math.cos(Math.PI / 12),
];
/** A direction in the plane of the turned view. */
const ACROSS: Types.Point3 = [
  Math.cos(Math.PI / 12),
  0,
  -Math.sin(Math.PI / 12),
];

/** A CT-like volume around the origin, as core's slice planes read it. */
function createVolume() {
  const geometry = {
    dimensions: [40, 40, 30] as Types.Point3,
    spacing: [0.977, 0.977, 3.27] as Types.Point3,
    origin: [-19.5, -19.5, -48.3] as Types.Point3,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  };
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(geometry.dimensions);
  imageData.setSpacing(geometry.spacing);
  imageData.setOrigin(geometry.origin);
  imageData.setDirection(geometry.direction);

  return { ...geometry, imageData };
}

/**
 * A planar viewport that cuts the slices of the volume of `createVolume`
 * along `normal`, with the camera at `focalPoint`, drawn on the GPU.
 */
function createVolumeViewport(normal: Types.Point3, focalPoint: Types.Point3) {
  const renderer = vtkRenderer.newInstance();
  const viewport = {
    id: 'slice-props-volume',
    type: 'planar',
    element: document.createElement('div'),
    isDestroyed: false,
    focalPoint,
    render: jest.fn(),
    getRenderer: () => renderer,
    getCurrentMode: () => 'volume',
    getVolumeId: () => 'ct-volume',
    getResolvedView: () => ({
      toICamera: () => ({
        focalPoint: viewport.focalPoint,
        position: alongNormal(viewport.focalPoint, normal, 100),
        viewPlaneNormal: normal,
      }),
    }),
    getViewReference: () => ({
      cameraFocalPoint: viewport.focalPoint,
      viewPlaneNormal: normal,
    }),
    getSourceDisplaySetId: () => 'ct',
    getRenderPlan: () => [
      { displaySetId: 'ct', role: 'source', draw: 'webgl' },
    ],
  };

  return viewport;
}

/** A point moved by `distance` along `normal`. */
function alongNormal(
  point: ArrayLike<number>,
  normal: Types.Point3,
  distance: number
): Types.Point3 {
  return [0, 1, 2].map(
    (axis) => point[axis] + normal[axis] * distance
  ) as Types.Point3;
}

/**
 * The slice of a viewport nearest its focal point, by core's slice planes:
 * its centre, midway between its two planes, and the step to the next slice.
 */
function sliceOn(viewport: ReturnType<typeof createVolumeViewport>) {
  const { focalPoint, viewPlaneNormal } = viewport
    .getResolvedView()
    .toICamera();
  const slices = utilities
    .getSlicesClippingPlanes(viewport as never)
    .map(({ planes: [{ origin }, { origin: other }] }) => {
      const point = vec3.lerp(vec3.create(), origin, other, 0.5);
      return { point, offset: vec3.dot(viewPlaneNormal, point) };
    });
  const drawn = vec3.dot(viewPlaneNormal, focalPoint);
  const away = ({ offset }) => Math.abs(offset - drawn);
  const centre = slices.reduce((a, b) => (away(b) < away(a) ? b : a));

  return { centre, step: Math.abs(slices[1].offset - slices[0].offset) };
}

/** The depth along `normal` of each point of the lines that the prop draws. */
function depthsOf(actor: vtkActor, normal: Types.Point3): number[] {
  const points = actor.getMapper().getInputData().getPoints().getData();
  const depths = [];
  for (let i = 0; i < points.length; i += 3)
    depths.push(vec3.dot(normal, [points[i], points[i + 1], points[i + 2]]));

  return depths;
}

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

  it('cuts at the plane that the viewport draws, the focal point of its camera, in a viewport without slices', () => {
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

  it('cuts a turned view at the centre of the slice on display, nearest the drawn plane in world coordinates, and draws the lines on the drawn plane', () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue(createVolume() as never);
    const turned = createVolumeViewport(TURNED, [0, 0, 0]);
    viewport = turned as never;
    const { centre, step } = sliceOn(turned);
    // A turn about a point between two slices draws 0.3 of a step past one.
    turned.focalPoint = alongNormal(centre.point, TURNED, 0.3 * step);
    addOrUpdateSurfaceSliceProp(
      turned as never,
      createSphere(),
      'seg-Surface-1'
    );

    const actor = propOf(turned as never);
    const depths = depthsOf(actor, TURNED);
    const drawn = vec3.dot(turned.focalPoint, TURNED);
    const shift = vec3.dot(actor.getPosition(), TURNED);
    expect(depths.length).toBeGreaterThan(0);
    depths.forEach((depth) => {
      // Core's planes are float32: their centre is known to 1e-4 mm.
      expect(depth).toBeCloseTo(centre.offset, 4);
      // Moved onto the drawn plane, and 1 µm toward the camera.
      expect(depth + shift).toBeCloseTo(drawn + 0.001, 4);
    });
  });

  it('shares its cut with the intersection tool, which cuts the plane of the view reference', () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue(createVolume() as never);
    const axial = createVolumeViewport([0, 0, 1], [0, 0, 0]);
    viewport = axial as never;
    // The centre of core's float32 planes lies micrometres from the view's.
    axial.focalPoint = alongNormal(
      sliceOn(axial).centre.point,
      [0, 0, 1],
      2e-6
    );
    const sphere = createSphere();
    addOrUpdateSurfaceSliceProp(axial as never, sphere, 'seg-Surface-1');
    const lines = propOf(axial as never)
      .getMapper()
      .getInputData();
    const { cameraFocalPoint, viewPlaneNormal } = axial.getViewReference();

    expect(surfaceCut(sphere, cameraFocalPoint, viewPlaneNormal).points).toBe(
      lines.getPoints().getData()
    );
  });

  it('keeps the cut of the slice on display when a turned view pans', () => {
    jest.spyOn(cache, 'getVolume').mockReturnValue(createVolume() as never);
    const turned = createVolumeViewport(TURNED, [0, 0, 0]);
    viewport = turned as never;
    turned.focalPoint = alongNormal(sliceOn(turned).centre.point, TURNED, 0);
    addOrUpdateSurfaceSliceProp(
      turned as never,
      createSphere(),
      'seg-Surface-1'
    );
    const lines = propOf(turned as never)
      .getMapper()
      .getInputData();
    turned.render.mockClear();

    // The planes of core's slices move by float rounding with a pan.
    turned.focalPoint = alongNormal(turned.focalPoint, ACROSS, 7.3);
    turned.focalPoint[1] -= 4.1;
    turned.element.dispatchEvent(new Event(Enums.Events.CAMERA_MODIFIED));

    expect(
      propOf(turned as never)
        .getMapper()
        .getInputData()
    ).toBe(lines);
    expect(turned.render).not.toHaveBeenCalled();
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
