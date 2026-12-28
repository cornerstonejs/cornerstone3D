import * as cornerstone3D from '../src/index';
import * as csTools3d from '../../tools/src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { clipAndCacheSurfacesForViewport } from '../../polymorphic-segmentation/src/utilities/clipAndCacheSurfacesForViewport';
import legacyValues from './fixtures/legacyVolumeViewportSlices.json';

const { Enums, volumeLoader, utilities, cache, metaData } = cornerstone3D;
const { ViewportType, OrientationAxis, Events } = Enums;

const renderingEngineId = utilities.uuidv4();

const OBLIQUE = {
  viewPlaneNormal: [Math.SQRT1_2, 0, Math.SQRT1_2],
  viewUp: [0, -1, 0],
};

/**
 * What `MIPJumpToClickTool` did on the legacy volume viewports for a click
 * at the world point 14, 9.5, 6 of a sagittal viewport: the slice index of
 * its axial target, and the focal point of the target along z. The volume of
 * the tests is 11 mm deep and the line of sight keeps 10 mm from each bound
 * of the volume, so the tool finds no point and the target does not move, on
 * the legacy viewport as on a next one: the target keeps the slice it opened
 * on. The legacy viewport opened on index 5 (z = 6), the middle in volume
 * order; a next viewport opens on the middle in view order, index 6 (z = 5).
 */
const LEGACY_MIP_JUMP_TARGET = { sliceIndex: 6, focalPointZ: 5 };

/**
 * The index of the slice that `getCurrentVolumeViewportSlice` of the legacy
 * volume viewport read in `LEGACY_SLICES`: `scroll(2)` from the slice it
 * opened on, the middle in volume order. A next viewport opens on the middle
 * in view order, one slice further in the axial and the coronal view, whose
 * normals point against k and j, so the tests go to these indices.
 */
const LEGACY_SLICE_INDEX = { axial: 7, sagittal: 17, coronal: 21 };

/**
 * What `getCurrentVolumeViewportSlice` gave for the legacy volume viewport
 * of the tests in each view after `scroll(2)`: the size, the pixels and the
 * two matrices of the slice. Its matrices say where a pixel is on the pane,
 * and its pixels do not in the sagittal and the coronal view: their rows come
 * from the bottom up.
 */
const LEGACY_SLICES = legacyValues.slices;

/** The pixels of a legacy slice in the rows of the pane. */
function rowsOnPane({ width, height, scalarData }, name) {
  const pixels = Array.from(scalarData);
  const rows = Array.from({ length: height }, (_, row) =>
    pixels.slice(row * width, (row + 1) * width)
  );

  return (name === 'axial' ? rows : rows.reverse()).flat();
}

/**
 * The contours that `getCachedContours` gave for the legacy volume viewport,
 * sagittal, for the box surface of the tests.
 */
const LEGACY_SURFACE_CONTOURS = legacyValues.surfaceContours;

/**
 * Makes a direct next planar viewport with the id `next`, of 400 by 300
 * pixels, in the rendering engine.
 */
function createNextViewport(renderingEngine, { orientation, nextId = 'next' }) {
  testUtils.createViewports(renderingEngine, {
    orientation,
    width: 400,
    height: 300,
    useEnableElement: true,
    viewportId: nextId,
    viewportType: ViewportType.PLANAR,
  });

  return renderingEngine.getViewport(nextId);
}

/** The image ids of a stack of 10 images 1 mm apart along z. */
function createStackImageIds(options = {}) {
  return Array.from({ length: 10 }, (_, sliceIndex) =>
    testUtils.encodeImageIdInfo({
      loader: 'fakeImageLoader',
      name: 'imageURI',
      id: 'stackImages',
      rows: 64,
      columns: 64,
      barStart: 10,
      barWidth: 5,
      xSpacing: 1,
      ySpacing: 1,
      sliceIndex,
      ...options,
    })
  );
}

/**
 * Makes and caches a volume of the fake volume loader: 40 columns, 30 rows
 * and 12 slices, so the extent differs along each axis.
 */
async function createVolume(name = 'volumeURI') {
  const volumeId = testUtils.encodeVolumeIdInfo({
    loader: 'fakeVolumeLoader',
    name,
    id: name,
    rows: 30,
    columns: 40,
    slices: 12,
    xSpacing: 1,
    ySpacing: 1,
    zSpacing: 1,
  });

  await volumeLoader.createAndCacheVolume(volumeId, { imageIds: [] });

  return volumeId;
}

/** Resolves when `check` gives true, checked once per animation frame. */
function waitFor(check, timeout = 4000) {
  const start = performance.now();

  return new Promise((resolve, reject) => {
    const step = () => {
      if (check()) {
        resolve();
      } else if (performance.now() - start > timeout) {
        reject(new Error('waitFor timed out'));
      } else {
        requestAnimationFrame(step);
      }
    };

    step();
  });
}

/** Renders the viewport and resolves at its next IMAGE_RENDERED event. */
function renderAndWait(viewport) {
  return new Promise((resolve) => {
    viewport.element.addEventListener(Events.IMAGE_RENDERED, resolve, {
      once: true,
    });
    viewport.render();
  });
}

/** Shows a stack on the direct next viewport through a display set. */
async function showNextStack(viewport, imageIds) {
  const displaySetId = `stack:${viewport.id}`;

  cornerstone3D.displaySetRegistry.add(displaySetId, {
    imageIds,
  });
  await viewport.setDisplaySets({
    displaySetId,
    options: {
      orientation: OrientationAxis.ACQUISITION,
      initialImageIdIndex: 0,
    },
  });
  await renderAndWait(viewport);
}

/**
 * Shows volumes on the direct next viewport through display sets: the first
 * is the source, the others are overlays. `options` are added to the options
 * of each display set.
 */
async function showNextVolumes(viewport, volumeIds, orientation, options) {
  const entries = volumeIds.map((volumeId, index) => {
    const displaySetId = `volume:${viewport.id}:${index}`;

    cornerstone3D.displaySetRegistry.add(displaySetId, {
      imageIds: cache.getVolume(volumeId).imageIds,
      volumeId,
    });

    return {
      displaySetId,
      options: index
        ? { role: 'overlay', orientation, ...options }
        : { orientation, ...options },
    };
  });

  await viewport.setDisplaySets(...entries);
  await viewport.ensureVolume();
  await renderAndWait(viewport);
}

/**
 * Makes a direct next viewport and shows volumes on it in an orientation.
 * `options` are added to the options of each display set.
 */
async function showVolume(renderingEngine, orientation, volumeIds, options) {
  const axis =
    typeof orientation === 'object' ? OrientationAxis.AXIAL : orientation;
  const next = createNextViewport(renderingEngine, { orientation: axis });

  await showNextVolumes(next, volumeIds, axis, options);

  if (typeof orientation === 'object') {
    next.setOrientation(orientation);
    await renderAndWait(next);
  }

  return next;
}

/** Scrolls a stack viewport to an image and waits until it shows it. */
async function showImage(viewport, imageIdIndex) {
  const imageId = viewport.getImageIds()[imageIdIndex];

  await viewport.setImageIdIndex(imageIdIndex);
  viewport.render();
  await waitFor(() => viewport.getCurrentImageId() === imageId);
  await renderAndWait(viewport);
}

function nextCamera(viewport) {
  return viewport.getResolvedView().toICamera();
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function expectPointsClose(actual, expected, precision = 4) {
  expect(actual.length).toBe(expected.length);
  Array.from(actual).forEach((value, index) => {
    expect(value).toBeCloseTo(expected[index], precision);
  });
}

/**
 * A closed box surface of 12 triangles inside the fake volume, as the
 * polymorphic segmentation takes surfaces: flat points and vtk.js cells.
 */
function createBoxSurfaceInfo() {
  const [x0, x1, y0, y1, z0, z1] = [5.5, 15.5, 4.5, 20.5, 2.5, 8.5];
  const points = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ].flat();
  const triangles = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ];

  return {
    id: 'boxSurface',
    points,
    polys: triangles.flatMap((triangle) => [3, ...triangle]),
    segmentIndex: 1,
  };
}

/**
 * The contours that the surface clipping cached for one viewport, by cache
 * id without the viewport id, with the points by `sortedPointsOf`.
 */
function getCachedContours(polyDataCache, viewportId) {
  const prefix = `${viewportId}-`;

  return Array.from(polyDataCache.get(1) ?? [])
    .filter(([cacheId, result]) => cacheId.startsWith(prefix) && result)
    .map(([cacheId, result]) => [
      cacheId.slice(prefix.length),
      result.numberOfCells,
      sortedPointsOf(result.points),
    ])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The points of a contour as x y z triples to 1e-3 mm, in ascending order:
 * the cut gives the same points as the legacy cutter, in another order.
 */
function sortedPointsOf(points) {
  const triples = [];

  for (let i = 0; i < points.length; i += 3) {
    triples.push(
      [points[i], points[i + 1], points[i + 2]].map(
        (value) => Math.round(value * 1000) / 1000
      )
    );
  }

  return triples.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

const VOLUME_ORIENTATIONS = [
  ['axial', OrientationAxis.AXIAL],
  ['sagittal', OrientationAxis.SAGITTAL],
  ['oblique', OBLIQUE],
];

/**
 * The planes that `getSlicesClippingPlanes` of the legacy volume viewport
 * class of 5.x gave for the volume of the tests in each view: the number of
 * slices, the two planes of slice 0, and the step of both origins from one
 * slice to the next. The values were read from that class before it was
 * deleted.
 */
const LEGACY_SLICE_PLANES = {
  axial: {
    slices: 12,
    planes: [
      { normal: [0, 0, -1], origin: [14.5, 19.5, 11.05] },
      { normal: [0, 0, 1], origin: [14.5, 19.5, 10.95] },
    ],
    step: [0, 0, -1],
  },
  sagittal: {
    slices: 30,
    planes: [
      { normal: [1, 0, 0], origin: [-0.05, 19.5, 5.5] },
      { normal: [-1, 0, 0], origin: [0.05, 19.5, 5.5] },
    ],
    step: [1, 0, 0],
  },
  oblique: {
    slices: 29,
    planes: [
      {
        normal: [Math.SQRT1_2, 0, Math.SQRT1_2],
        origin: [4.565149893751647, 19.5, -4.434850106248353],
      },
      {
        normal: [-Math.SQRT1_2, 0, -Math.SQRT1_2],
        origin: [4.635860571870301, 19.5, -4.364139428129699],
      },
    ],
    step: [Math.SQRT1_2, 0, Math.SQRT1_2],
  },
};

/** The legacy planes of each slice of a view of `LEGACY_SLICE_PLANES`. */
function legacySlicePlanes(name) {
  const { slices, planes, step } = LEGACY_SLICE_PLANES[name];

  return Array.from({ length: slices }, (_, sliceIndex) => ({
    sliceIndex,
    planes: planes.map(({ normal, origin }) => ({
      normal,
      origin: origin.map((value, axis) => value + sliceIndex * step[axis]),
    })),
  }));
}

describe('Direct next planar viewport against the legacy viewports -- ', () => {
  let renderingEngine;

  beforeEach(function () {
    const testEnv = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
    renderingEngine = testEnv.renderingEngine;
  });

  afterEach(function () {
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  describe('a point in the line of sight', () => {
    it('let MIPJumpToClickTool move a direct next viewport as a legacy one', async function () {
      const volumeId = await createVolume();
      const next = await showVolume(renderingEngine, OrientationAxis.SAGITTAL, [
        volumeId,
      ]);
      const nextTarget = createNextViewport(renderingEngine, {
        orientation: OrientationAxis.AXIAL,
        nextId: 'nextTarget',
      });

      await showNextVolumes(nextTarget, [volumeId], OrientationAxis.AXIAL);

      const click = (viewport, targetViewportId) => {
        const tool = new csTools3d.MIPJumpToClickTool({
          configuration: { targetViewportIds: [targetViewportId] },
        });

        tool.mouseClickCallback({
          detail: {
            element: viewport.element,
            currentPoints: { world: [14, 9.5, 6] },
          },
        });
      };

      click(next, 'nextTarget');

      expect(nextTarget.getSliceIndex()).toBe(
        LEGACY_MIP_JUMP_TARGET.sliceIndex
      );
      expect(dot(nextCamera(nextTarget).focalPoint, [0, 0, 1])).toBeCloseTo(
        LEGACY_MIP_JUMP_TARGET.focalPointZ,
        3
      );
    });
  });

  describe('the slice of the view', () => {
    [
      ['axial', OrientationAxis.AXIAL],
      ['sagittal', OrientationAxis.SAGITTAL],
      ['coronal', OrientationAxis.CORONAL],
    ].forEach(([name, orientation]) => {
      it(`give the legacy slice in the ${name} view, in the rows of the pane`, async function () {
        const volumeId = await createVolume();
        const next = await showVolume(renderingEngine, orientation, [volumeId]);

        await next.setImageIdIndex(LEGACY_SLICE_INDEX[name]);
        await renderAndWait(next);

        const legacySlice = LEGACY_SLICES[name];
        // The 5.x name on purpose: a caller of 5.x gets the same slice.
        const nextSlice = utilities.getCurrentVolumeViewportSlice(next);

        expect(nextSlice.width).toBe(legacySlice.width);
        expect(nextSlice.height).toBe(legacySlice.height);
        expect(Array.from(nextSlice.scalarData)).toEqual(
          rowsOnPane(legacySlice, name)
        );
        expectPointsClose(
          nextSlice.sliceToIndexMatrix,
          legacySlice.sliceToIndexMatrix
        );
        expectPointsClose(
          nextSlice.indexToSliceMatrix,
          legacySlice.indexToSliceMatrix
        );
      });
    });
  });

  describe('the clipping planes of each slice', () => {
    VOLUME_ORIENTATIONS.filter(([name]) => name !== 'oblique').forEach(
      ([name, orientation]) => {
        it(`give the legacy plane of each slice in the ${name} view, within 1e-3 mm, 5e-3 mm when oblique`, async function () {
          const volumeId = await createVolume();
          const next = await showVolume(renderingEngine, orientation, [
            volumeId,
          ]);
          const precision = typeof orientation === 'object' ? 2 : 3;
          const legacyPlanes = legacySlicePlanes(name);
          const nextPlanes = utilities.getSlicesClippingPlanes(next);

          expect(legacyPlanes.length).toBeGreaterThan(0);
          expect(nextPlanes.length).toBe(legacyPlanes.length);
          nextPlanes.forEach(({ sliceIndex, planes }, index) => {
            expect(sliceIndex).toBe(legacyPlanes[index].sliceIndex);
            expect(planes.length).toBe(2);
            planes.forEach((plane, planeIndex) => {
              const legacyPlane = legacyPlanes[index].planes[planeIndex];

              expectPointsClose(plane.normal, legacyPlane.normal);
              expectPointsClose(plane.origin, legacyPlane.origin, precision);
            });
          });
        });
      }
    );

    it('give the plane of each slice of the slice grid in the oblique view, one voxel thickness apart, fewer than the legacy ones, the current one nearest to the view', async function () {
      const volumeId = await createVolume();
      const next = await showVolume(renderingEngine, OBLIQUE, [volumeId]);
      const normal = OBLIQUE.viewPlaneNormal;
      const nextPlanes = utilities.getSlicesClippingPlanes(next);
      const depths = nextPlanes.map(({ planes }) =>
        dot(planes[0].origin, normal)
      );
      const current = next.getCurrentImageIdIndex();

      expect(nextPlanes.length).toBe(next.getNumberOfSlices());
      expect(nextPlanes.length).toBeLessThan(
        LEGACY_SLICE_PLANES.oblique.slices
      );
      nextPlanes.forEach(({ sliceIndex, planes }, index) => {
        expect(sliceIndex).toBe(index);
        expectPointsClose(planes[0].normal, normal);
        if (index > 0) {
          expect(depths[index] - depths[index - 1]).toBeCloseTo(Math.SQRT2, 3);
        }
      });
      expect(
        Math.abs(
          depths[current] + 0.05 - dot(nextCamera(next).focalPoint, normal)
        )
      ).toBeLessThanOrEqual(Math.SQRT2 / 2);
    });

    it('let a surface be cut into the contours of each slice at its centre, 0.05 mm past the cut of a legacy viewport', async function () {
      const volumeId = await createVolume();
      const next = await showVolume(renderingEngine, OrientationAxis.SAGITTAL, [
        volumeId,
      ]);
      const surfacesInfo = [createBoxSurfaceInfo()];
      const polyDataCache = await clipAndCacheSurfacesForViewport(
        surfacesInfo,
        next
      );
      const legacyContours = LEGACY_SURFACE_CONTOURS.map(
        ([cacheId, numberOfCells, points]) => [
          cacheId,
          numberOfCells,
          sortedPointsOf(points),
        ]
      );
      const contours = getCachedContours(polyDataCache, next.id);
      const shapes = (list) =>
        list.map(([cacheId, numberOfCells, points]) => [
          cacheId,
          numberOfCells,
          points.length,
        ]);

      expect(legacyContours.length).toBeGreaterThan(0);
      expect(shapes(contours)).toEqual(shapes(legacyContours));
      // The legacy viewport cut each slice at its first clipping plane,
      // 0.05 mm before the centre. A point on a diagonal of a face of the box
      // slides along it by 0.05 mm times its slope, at most 16 / 10.
      const slide = 0.05 * (16 / 10);

      contours.forEach(([, , points], index) => {
        const legacyPoints = legacyContours[index][2];

        points.forEach(([x, y, z], pointIndex) => {
          const [legacyX, legacyY, legacyZ] = legacyPoints[pointIndex];

          expect(x).toBeCloseTo(legacyX + 0.05, 3);
          expect(Math.abs(y - legacyY) + Math.abs(z - legacyZ)).toBeLessThan(
            slide + 1e-3
          );
        });
      });
    });
  });

  describe('isDestroyed', () => {
    it('is false while enabled and true once the engine disables the viewport', async function () {
      const next = createNextViewport(renderingEngine, {
        orientation: OrientationAxis.ACQUISITION,
      });

      await showNextStack(next, createStackImageIds());

      expect(next.isDestroyed).toBe(false);

      renderingEngine.disableElement('next');

      expect(next.isDestroyed).toBe(true);
      expect('isDisabled' in next).toBe(false);
    });
  });

  describe('a change of orientation', () => {
    it('lets OrientationControllerTool add and remove its marker on a direct next viewport', async function () {
      const volumeId = await createVolume();
      // The controller draws with WebGL: a viewport that draws on the CPU
      // gets none.
      const next = await showVolume(
        renderingEngine,
        OrientationAxis.SAGITTAL,
        [volumeId],
        { renderBackend: 'gpu' }
      );
      const tool = new csTools3d.OrientationControllerTool();

      expect(() =>
        tool.addMarkerToViewport(next.id, renderingEngine.id)
      ).not.toThrow();
      expect(tool.widget.getActors(next.id)).toBeDefined();
      expect(tool.hasOrientationMarker(next.id)).toBe(true);
      expect(() =>
        tool.onViewportRemoved({
          detail: {
            viewportId: next.id,
            renderingEngineId: renderingEngine.id,
            toolGroupId: tool.toolGroupId,
          },
        })
      ).not.toThrow();
      expect(tool.hasOrientationMarker(next.id)).toBe(false);
    });
  });
});
