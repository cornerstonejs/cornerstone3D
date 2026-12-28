import { expose } from 'comlink';
import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import {
  addOrUpdateSurfaceSliceProp,
  removeSurfaceSliceProps,
} from '@cornerstonejs/tools/tools/displayTools/Surface/surfaceSliceProps';
import '../workers/polySegConverters';
import { createContourAnnotations } from './utils/createContourAnnotations';

jest.mock('comlink', () => ({
  expose: jest.fn(),
  transfer: jest.fn((result) => result),
}));

// The two ways a planar viewport shows a surface: 'Surface' cuts the slice
// on display on the main thread, 'Contour' cuts every slice in the worker and
// makes contour annotations of the slice on display.
const worker = (expose as jest.Mock).mock.calls
  .map(([api]) => api)
  .find((api) => api?.cutSurfacesIntoPlanes);

type Point3 = Types.Point3;

const TURN = Math.PI / 12;
const VIEWS: Record<string, { normal: Point3; across: Point3; up: Point3 }> = {
  axial: { normal: [0, 0, 1], across: [1, 0, 0], up: [0, 1, 0] },
  sagittal: { normal: [1, 0, 0], across: [0, 1, 0], up: [0, 0, 1] },
  // Axial turned by 15° about the y axis.
  oblique: {
    normal: [Math.sin(TURN), 0, Math.cos(TURN)],
    across: [Math.cos(TURN), 0, -Math.sin(TURN)],
    up: [0, 1, 0],
  },
};

/** A CT-like volume around the origin, as core's slice planes read it. */
function createVolume() {
  const geometry = {
    dimensions: [40, 40, 30] as Point3,
    spacing: [0.977, 0.977, 3.27] as Point3,
    origin: [-19.5, -19.5, -48.3] as Point3,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  };
  const imageData = vtkImageData.newInstance();
  imageData.setDimensions(geometry.dimensions);
  imageData.setSpacing(geometry.spacing);
  imageData.setOrigin(geometry.origin);
  imageData.setDirection(geometry.direction);

  return { ...geometry, imageData };
}

/** A planar viewport that cuts the slices of the volume along `normal`. */
function createViewport(normal: Point3, focalPoint: Point3) {
  const renderer = vtkRenderer.newInstance();
  const viewport = {
    id: 'cut-view',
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
        position: along(viewport.focalPoint, normal, 100),
        viewPlaneNormal: normal,
      }),
    }),
    getViewReference: (specifier?: { sliceIndex?: number }) => ({
      FrameOfReferenceUID: 'frame',
      viewPlaneNormal: normal,
      cameraFocalPoint: viewport.focalPoint,
      sliceIndex: specifier?.sliceIndex,
    }),
    getSourceDisplaySetId: () => 'ct',
    getRenderPlan: () => [
      { displaySetId: 'ct', role: 'source', draw: 'webgl' },
    ],
  };

  return viewport;
}

type Viewport = ReturnType<typeof createViewport>;

function along(point: ArrayLike<number>, direction: Point3, distance: number) {
  return [0, 1, 2].map(
    (axis) => point[axis] + direction[axis] * distance
  ) as Point3;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The slices of a viewport by core's planes, each with the point midway
 * between its two planes, the centre that both ways cut, and the slice
 * nearest a depth along the normal.
 */
function slicesOf(viewport: Viewport, normal: Point3) {
  const slices = utilities
    .getSlicesClippingPlanes(viewport as never)
    .map(({ sliceIndex, planes: [{ origin: a }, { origin: b }] }) => {
      const centre = [0, 1, 2].map((axis) => (a[axis] + b[axis]) * 0.5);
      return { sliceIndex, centre: centre as Point3 };
    });
  const nearest = (depth: number) =>
    slices.reduce((x, y) =>
      Math.abs(dot(y.centre, normal) - depth) <
      Math.abs(dot(x.centre, normal) - depth)
        ? y
        : x
    );

  return { slices, nearest };
}

/**
 * An octahedron whose four middle vertices lie on the plane of `normal`
 * through `centre`, 6 mm from it, with tips 5 mm above and below.
 */
function octahedron({ normal, across, up }, centre: Point3): Types.ISurface {
  const at = (n: number, u: number, v: number) =>
    [0, 1, 2].map(
      (axis) =>
        centre[axis] + normal[axis] * n + across[axis] * u + up[axis] * v
    );

  return {
    points: [
      ...at(0, 6, 0),
      ...at(0, 0, 6),
      ...at(0, -6, 0),
      ...at(0, 0, -6),
      ...at(5, 0, 0),
      ...at(-5, 0, 0),
    ],
    polys: [
      3, 0, 1, 4, 3, 1, 2, 4, 3, 2, 3, 4, 3, 3, 0, 4, 3, 1, 0, 5, 3, 2, 1, 5, 3,
      3, 2, 5, 3, 0, 3, 5,
    ],
  } as unknown as Types.ISurface;
}

/** A closed sphere of radius 8 mm around the origin. */
function sphere(): Types.ISurface {
  const source = vtkSphereSource.newInstance({
    center: [0, 0, 0],
    radius: 8,
    phiResolution: 24,
    thetaResolution: 24,
  });
  source.update();
  const polyData = source.getOutputData();

  return {
    points: Array.from(polyData.getPoints().getData()),
    polys: Array.from(polyData.getPolys().getData()),
  } as unknown as Types.ISurface;
}

/** The cut of the 'Contour' way for every slice, from the worker. */
async function contourCuts(viewport: Viewport, surface: Types.ISurface) {
  const planesInfo = utilities.getSlicesClippingPlanes(viewport as never);
  const { cuts } = await worker.cutSurfacesIntoPlanes(
    {
      planesByView: [planesInfo],
      surfacesInfo: [{ ...surface, id: 'mesh', segmentIndex: 1 }],
    },
    () => undefined
  );

  return cuts[0];
}

/** The lines of the 'Surface' way on the slice on display. */
function surfaceCut(viewport: Viewport, surface: Types.ISurface) {
  addOrUpdateSurfaceSliceProp(
    viewport as never,
    {
      ...surface,
      id: 'mesh',
      color: [255, 0, 0],
      visible: true,
      frameOfReferenceUID: 'frame',
    } as Types.ISurface,
    'organs-Surface-1'
  );
  const actor = viewport.getRenderer().getActors()[0] as vtkActor;
  const data = actor.getMapper().getInputData();

  return {
    points: Array.from(data.getPoints().getData() as Float32Array),
    lines: Array.from(data.getLines().getData() as Uint32Array),
  };
}

/** The points of lines in the coordinates of the plane of a view. */
function inPlane(points: ArrayLike<number>, { across, up }) {
  const result: [number, number][] = [];
  for (let i = 0; i < points.length; i += 3) {
    const point = [points[i], points[i + 1], points[i + 2]];
    result.push([dot(point, across), dot(point, up)]);
  }

  return result.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** The points of the contour annotations that the 'Contour' way draws. */
function annotationPoints(
  viewport: Viewport,
  cut: { points: Float32Array; lines: Uint32Array; numberOfCells: number }
) {
  const annotations = createContourAnnotations(new Map([[1, [cut]]]), {
    viewport: viewport as never,
    segmentationId: 'organs',
  });
  const polylines = annotations.map(
    ({ data }) => (data as { contour: { polyline: Point3[] } }).contour.polyline
  );

  return {
    count: polylines.length,
    points: polylines.flatMap((polyline) =>
      polyline.flatMap((point) => Array.from(point))
    ),
  };
}

let viewport: Viewport;

beforeEach(() => {
  jest.spyOn(cache, 'getVolume').mockReturnValue(createVolume() as never);
});

afterEach(() => {
  removeSurfaceSliceProps(viewport as never, 'organs-Surface-');
  jest.restoreAllMocks();
});

it.each(['axial', 'sagittal'])(
  'the two ways show the same lines on %s slices, cut through vertices of the mesh at the slice centre',
  async (name) => {
    const view = VIEWS[name];
    viewport = createViewport(view.normal, [0.3, -0.7, 1]);
    const { nearest } = slicesOf(viewport, view.normal);
    const slice = nearest(dot(viewport.focalPoint, view.normal));
    viewport.focalPoint = slice.centre;
    // Its middle vertices lie on the plane midway between the slice planes.
    const mesh = octahedron(view, slice.centre);

    const contour = (await contourCuts(viewport, mesh)).get(slice.sliceIndex);
    const surface = surfaceCut(viewport, mesh);
    const cut = contour.get(1);

    expect(Array.from(cut.points)).toEqual(surface.points);
    expect(Array.from(cut.lines)).toEqual(surface.lines);
    // The cut goes through the four middle vertices, as float32 points.
    const middle = inPlane(Float32Array.from(mesh.points.slice(0, 12)), view);
    expect(inPlane(surface.points, view)).toEqual(middle);
    // The annotations that the 'Contour' way draws hold the same points.
    const drawn = annotationPoints(viewport, cut);
    expect(drawn.count).toBe(1);
    expect(inPlane(drawn.points, view)).toEqual(middle);
  }
);

it('the two ways show the same lines on an oblique view that draws between two slices', async () => {
  const view = VIEWS.oblique;
  viewport = createViewport(view.normal, [0, 0, 0]);
  const { slices, nearest } = slicesOf(viewport, view.normal);
  const slice = nearest(0);
  const step = Math.abs(
    dot(slices[1].centre, view.normal) - dot(slices[0].centre, view.normal)
  );
  // Turned about a point 0.3 of a step past the centre of a slice.
  viewport.focalPoint = along(slice.centre, view.normal, 0.3 * step);
  const mesh = sphere();

  const contour = (await contourCuts(viewport, mesh)).get(slice.sliceIndex);
  const surface = surfaceCut(viewport, mesh);
  const cut = contour.get(1);

  expect(Array.from(cut.points)).toEqual(surface.points);
  expect(Array.from(cut.lines)).toEqual(surface.lines);
  const drawn = annotationPoints(viewport, cut);
  const lines = inPlane(surface.points, view);
  const shown = inPlane(drawn.points, view);
  expect(drawn.count).toBe(1);
  expect(shown).toHaveLength(lines.length);
  // The annotations move onto core's float32 slice centre.
  shown.forEach(([u, v], i) => {
    expect(u).toBeCloseTo(lines[i][0], 4);
    expect(v).toBeCloseTo(lines[i][1], 4);
  });
});

it('the two ways agree to a micrometre on an oblique view whose slice planes moved with a pan', async () => {
  const view = VIEWS.oblique;
  const cutView = createViewport(view.normal, [0, 0, 0]);
  const { nearest } = slicesOf(cutView, view.normal);
  const slice = nearest(0);
  cutView.focalPoint = slice.centre;
  const mesh = sphere();
  const contour = (await contourCuts(cutView, mesh)).get(slice.sliceIndex);

  // The same slice after a pan: core's float32 planes move a little.
  viewport = createViewport(
    view.normal,
    along(along(slice.centre, view.across, 7.3), view.up, -4.1)
  );
  const surface = surfaceCut(viewport, mesh);
  const lines = inPlane(surface.points, view);
  const contourLines = inPlane(contour.get(1).points, view);

  expect(contourLines).toHaveLength(lines.length);
  contourLines.forEach(([u, v], i) => {
    expect(Math.abs(u - lines[i][0])).toBeLessThan(1e-3);
    expect(Math.abs(v - lines[i][1])).toBeLessThan(1e-3);
  });
});
