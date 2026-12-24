import { context } from '../src';
import { getToolCandidates } from '../src/stateManagement/annotation/toolAnnotations';
import * as cornerstone3D from '@cornerstonejs/core';
import * as csTools3d from '../src/index';
import * as polySeg from '../../polymorphic-segmentation/src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { pass } from '../../../utils/test/clock';
import { projectedContours } from '../src/display/projectedContours';
import { getConfig, setConfig } from '../src/config';
import {
  STRAIGHT_PLANE,
  createNextViewport,
  createSeries,
  renderAndWait,
  showStack,
  showVolume,
  waitFor,
  worldOfVoxel,
} from '../../core/test/utils/planarSeriesBothModes';

const { utilities, Enums, geometryLoader, getWebWorkerManager } = cornerstone3D;
const { GeometryType, OrientationAxis } = Enums;
const {
  ToolGroupManager,
  PlanarFreehandContourSegmentationTool,
  segmentation,
  display,
  annotation,
  Enums: csToolsEnums,
} = csTools3d;
const { Contour } = csToolsEnums.SegmentationRepresentations;

const renderingEngineId = utilities.uuidv4();
const toolGroupId = 'contourCutsMprNext';
const contourToolName = PlanarFreehandContourSegmentationTool.toolName;

/**
 * A series of 48 by 48 voxels of 1 mm and 24 axial slices 2 mm apart, from
 * x = -10, y = 5, z = 20: the slices of an RTSTRUCT lie on its images.
 */
const SIZE = {
  rows: 48,
  columns: 48,
  slices: 24,
  columnSpacing: 1,
  rowSpacing: 1,
  sliceSpacing: 2,
};

/** The world point of the middle voxel of the series, [14, 29, 44]. */
const CENTER = [14, 29, 44];

/** The radius of the synthetic sphere, in mm. */
const RADIUS = 9;

/** The z of each axial slice of the series. */
const SLICE_DEPTHS = Array.from(
  { length: SIZE.slices },
  (_, k) => STRAIGHT_PLANE.origin[2] + k * SIZE.sliceSpacing
);

/** The points of a circle of an axial plane, counter clockwise from +x. */
function circle([cx, cy], radius, z, count = 64) {
  return Array.from({ length: count }, (_, index) => {
    const angle = (2 * Math.PI * index) / count;

    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), z];
  });
}

/**
 * The circles of a sphere on the axial slices of the series that cross it
 * (|z - centre| < radius), one closed planar contour each.
 */
function sphereContours(center, radius) {
  return SLICE_DEPTHS.filter((z) => Math.abs(z - center[2]) < radius).map(
    (z) => [circle(center, Math.sqrt(radius ** 2 - (z - center[2]) ** 2), z)]
  );
}

/**
 * Adds a contour segmentation the way an application adds the contours of
 * an RTSTRUCT (OHIF `createSegmentationForRTDisplaySet`): one contour set
 * geometry per structure, its contours as `{ numberOfPoints, points, type:
 * 'CLOSED_PLANAR' }`, and a segmentation whose Contour representation holds
 * only the geometry ids. `structures` maps a segment index to the contours
 * of each slice (a list of point lists per slice).
 */
function addRtStructLikeSegmentation(segmentationId, structures) {
  const geometryIds = Object.entries(structures).map(
    ([segmentIndex, slices]) => {
      const geometryId = `${segmentationId}:structure-${segmentIndex}`;
      const data = slices.flat().map((points) => ({
        numberOfPoints: points.length,
        points,
        type: 'CLOSED_PLANAR',
        isSupported: false,
      }));

      geometryLoader.createAndCacheGeometry(geometryId, {
        type: GeometryType.CONTOUR,
        geometryData: {
          data,
          id: `structure-${segmentIndex}`,
          color: [200, 60, 60],
          frameOfReferenceUID: 'bothModesFrame',
          segmentIndex: Number(segmentIndex),
        },
      });

      return geometryId;
    }
  );

  segmentation.addSegmentations([
    {
      segmentationId,
      representation: { type: Contour, data: { geometryIds } },
      collectionId: segmentationId,
      segments: Object.fromEntries(
        Object.keys(structures).map((segmentIndex) => [
          segmentIndex,
          { segmentIndex: Number(segmentIndex), label: segmentIndex },
        ])
      ),
    },
  ]);
}

/**
 * Counts the tasks of the PolySeg worker by name from now on, and gives the
 * counts.
 */
function countWorkerTasks(duration) {
  const counts = {};
  const workerManager = getWebWorkerManager();
  const executeTask = workerManager.executeTask.bind(workerManager);

  spyOn(workerManager, 'executeTask').and.callFake((worker, task, ...rest) => {
    counts[task] = (counts[task] ?? 0) + 1;
    if (!duration) return executeTask(worker, task, ...rest);
    const start = performance.now();
    return executeTask(worker, task, ...rest).finally(() => {
      duration[task] = (duration[task] || 0) + performance.now() - start;
    });
  });

  return counts;
}

/**
 * A closed box surface of 12 triangles from `min` to `max`, cached as a
 * geometry, as a Surface representation holds it.
 */
function createBoxSurface(geometryId, [x0, y0, z0], [x1, y1, z1]) {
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

  geometryLoader.createAndCacheGeometry(geometryId, {
    type: GeometryType.SURFACE,
    geometryData: {
      id: geometryId,
      color: [200, 0, 0],
      frameOfReferenceUID: 'bothModesFrame',
      points,
      polys: triangles.flatMap((triangle) => [3, ...triangle]),
      segmentIndex: 1,
    },
  });
}

/** Every contour annotation of the frame of reference of the viewport. */
function contourAnnotations(viewport) {
  return getToolCandidates(contourToolName, viewport.element);
}

/** The contour annotations that the contour tool shows on the viewport. */
function shownContours(viewport) {
  const tools = ToolGroupManager.getToolGroup(toolGroupId);
  if (!tools.hasTool(contourToolName)) {
    return [];
  }

  const tool = tools.getToolInstance(contourToolName);
  return (
    tool.filterInteractableAnnotationsForElement(viewport.element, [
      ...contourAnnotations(viewport),
      ...projectedContours(viewport, contourToolName),
    ]) ?? []
  );
}

/** Resolves after two animation frames, when the annotations are drawn. */
function nextFrames() {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  );
}

/**
 * Makes the axial, sagittal and coronal next planar viewports of an MPR over
 * the volume of the series, each at the slice through `point`.
 */
async function createMpr(renderingEngine, series, point = CENTER) {
  const panes = {};

  for (const orientation of ['axial', 'sagittal', 'coronal']) {
    const viewport = createNextViewport(
      renderingEngine,
      `contourCuts-${orientation}`
    );

    ToolGroupManager.getToolGroup(toolGroupId).addViewport(
      viewport.id,
      renderingEngineId
    );
    await showVolume(viewport, series, 0, {
      orientation: OrientationAxis[orientation.toUpperCase()],
    });
    await moveToPoint(viewport, point);
    panes[orientation] = viewport;
  }

  return panes;
}

/** Moves the slice of a viewport in volume mode to the one through a point. */
async function moveToPoint(viewport, point) {
  viewport.setViewState({
    slice: { kind: 'volumePoint', sliceWorldPoint: point },
  });
  await renderAndWait(viewport);
}

/**
 * Shows the contour representation of the segmentation on the viewports in
 * the order given, as OHIF does after a hydration from the sagittal pane:
 * the pane that the RTSTRUCT was loaded in first.
 */
async function showContours(segmentationId, viewports) {
  for (const viewport of viewports) {
    const view = context.forViewport(viewport);
    view.configure({
      collections: {
        ...view.snapshot('effective').collections,
        [segmentationId]: 'edit',
      },
    });
  }
}

/** Waits until a viewport shows at least one contour, then for the draw. */
async function waitForShownContours(viewport, timeout = 15000) {
  await waitFor(() => shownContours(viewport).length > 0, timeout);
  await renderAndWait(viewport);
  await nextFrames();
}

/** Waits until the cut of the plane on display is drawn (or none to draw). */
async function settle(viewport) {
  await pass(100);
  await renderAndWait(viewport);
  await nextFrames();
}

/**
 * Two structures of the series: the sphere at the centre, and a smaller one
 * in front of it that the sagittal plane through the centre crosses and the
 * coronal plane through the centre does not.
 */
const HYDRATED_STRUCTURES = {
  1: sphereContours(CENTER, RADIUS),
  2: sphereContours([CENTER[0], CENTER[1] + 13, CENTER[2]], 5),
};

/**
 * Hydrates the segmentation of an RTSTRUCT loaded in the sagittal pane, the
 * way OHIF does: the RTSTRUCT pane leaves (its representation is removed and
 * its element disabled), a pane of the series is made under the same id, and
 * the contour representation is added to the sagittal, axial and coronal
 * panes. Gives the new sagittal pane.
 */
async function hydrate(renderingEngine, series, panes, segmentationId) {
  context.forViewport(panes.sagittal).restore({});
  renderingEngine.disableElement(panes.sagittal.id);

  const sagittal = createNextViewport(renderingEngine, panes.sagittal.id);

  ToolGroupManager.getToolGroup(toolGroupId).addViewport(
    sagittal.id,
    renderingEngineId
  );
  await showVolume(sagittal, series, 0, {
    orientation: OrientationAxis.SAGITTAL,
  });
  await moveToPoint(sagittal, CENTER);
  await showContours(segmentationId, [sagittal, panes.axial, panes.coronal]);

  return sagittal;
}

/** The segments whose contours a viewport shows, in order. */
function segmentsShown(viewport) {
  return [
    ...new Set(
      shownContours(viewport).map(
        (contour) => contour.data.segmentation.segmentIndex
      )
    ),
  ].sort((a, b) => a - b);
}

/**
 * Waits until a viewport shows the contours of these segments and no other,
 * then for the draw: the cuts of the segments come one by one.
 */
async function waitForSegments(viewport, segmentIndices, timeout = 15000) {
  await waitFor(
    () =>
      JSON.stringify(segmentsShown(viewport)) ===
      JSON.stringify(segmentIndices),
    timeout
  );
  await renderAndWait(viewport);
  await nextFrames();
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** The distance of a point from a centre, within the plane of a normal. */
function inPlaneDistance(point, center, normal) {
  const offset = sub(point, center);
  const along = dot(offset, normal);

  return Math.sqrt(Math.max(0, dot(offset, offset) - along ** 2));
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * The span of a contour along a direction: a cut through the middle of the
 * sphere goes around it, so it spans nearly its diameter both ways.
 */
function spanAlong(contour, direction) {
  const values = contour.data.contour.polyline.map((point) =>
    dot(point, direction)
  );

  return Math.max(...values) - Math.min(...values);
}

/**
 * Checks that a viewport shows one closed path, the cut of the sphere by the
 * plane of the slice on display. The points lie on one plane, within half a
 * slice of the focal point (an oblique slice need not pass through it), and
 * on the circle of the cut of the sphere by that plane: within one slice
 * spacing of its radius, as the surface made from contours 2 mm apart closes
 * between and beyond them. The path goes around, spanning nearly the
 * diameter of the circle along both directions of the plane.
 */
function expectCutOfTheSphere(viewport, center, radius) {
  const {
    viewPlaneNormal: normal,
    viewUp,
    cameraFocalPoint,
  } = viewport.getViewReference();
  const shown = shownContours(viewport);

  expect(shown.length).withContext('closed paths of the cut').toBe(1);
  expect(shown[0].data.contour.closed).toBe(true);

  const { polyline } = shown[0].data.contour;
  const planeOffset = dot(sub(polyline[0], cameraFocalPoint), normal);
  const offset = dot(sub(center, cameraFocalPoint), normal) - planeOffset;
  const centerOnPlane = sub(
    center,
    normal.map((value) => value * offset)
  );
  const radiusOnPlane = Math.sqrt(radius ** 2 - offset ** 2);

  expect(Math.abs(planeOffset))
    .withContext('distance of the cut from the focal point')
    .toBeLessThan(SIZE.sliceSpacing / 2);
  polyline.forEach((point) => {
    expect(Math.abs(dot(sub(point, cameraFocalPoint), normal) - planeOffset))
      .withContext('distance from the plane of the cut')
      .toBeLessThan(0.01);
    expect(
      Math.abs(inPlaneDistance(point, centerOnPlane, normal) - radiusOnPlane)
    )
      .withContext('distance from the circle of the cut')
      .toBeLessThanOrEqual(SIZE.sliceSpacing);
  });
  [viewUp, cross(viewUp, normal)].forEach((direction) => {
    expect(spanAlong(shown[0], direction))
      .withContext(`span along ${direction}`)
      .toBeGreaterThan(2 * radiusOnPlane - 2 * SIZE.sliceSpacing);
  });
}

describe('The contours of an RTSTRUCT on the panes of an MPR -- ', () => {
  let renderingEngine;
  let config;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    }).renderingEngine;
    config = getConfig();
    setConfig({ ...config, addons: { ...config.addons, polySeg } });
  });

  afterEach(function () {
    setConfig(config);
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  it('draws in the sagittal and coronal panes the cut of a sphere through its centre, and none outside it', async function () {
    const series = await createSeries({ id: 'contourCutsSphere', size: SIZE });
    const panes = await createMpr(renderingEngine, series);

    addRtStructLikeSegmentation('cutsSphere', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsSphere', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.sagittal);
    await waitForShownContours(panes.coronal);

    expectCutOfTheSphere(panes.sagittal, CENTER, RADIUS);
    expectCutOfTheSphere(panes.coronal, CENTER, RADIUS);

    await moveToPoint(panes.sagittal, worldOfVoxel(series, [5, 24, 12]));
    await settle(panes.sagittal);
    expect(shownContours(panes.sagittal).length)
      .withContext('a sagittal slice outside the sphere')
      .toBe(0);
  }, 60000);

  it('draws the cut after each turn of a pane, whose centre lies halfway between two rows and two columns', async function () {
    const series = await createSeries({ id: 'contourCutsTurn', size: SIZE });
    const viewport = createNextViewport(renderingEngine, 'contourCuts-turn');

    ToolGroupManager.getToolGroup(toolGroupId).addViewport(
      viewport.id,
      renderingEngineId
    );
    await showVolume(viewport, series, 0, {
      orientation: OrientationAxis.SAGITTAL,
    });
    // Where a mount in this orientation opens: on a column, and across it in
    // the centre of the volume.
    await moveToPoint(viewport, worldOfVoxel(series, [24, 23.5, 11.5]));
    addRtStructLikeSegmentation('cutsTurn', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsTurn', [viewport]);
    await waitForShownContours(viewport);

    for (const orientation of [
      OrientationAxis.CORONAL,
      OrientationAxis.SAGITTAL,
      OrientationAxis.CORONAL,
    ]) {
      viewport.setOrientation(orientation);
      await waitFor(
        () =>
          segmentation.getContourCutsState(viewport.id, 'cutsTurn') ===
          'complete',
        15000
      );
      await settle(viewport);

      expect(shownContours(viewport).length)
        .withContext(`contours after the turn to ${orientation}`)
        .toBe(1);
      expect(viewport.isReferenceViewable(viewport.getViewReference()))
        .withContext(`the slice on display after the turn to ${orientation}`)
        .toBe(true);
    }
  }, 60000);

  it('keeps the axial pane on its own contours, with no cut drawn over them', async function () {
    const series = await createSeries({ id: 'contourCutsAxial', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const contours = sphereContours(CENTER, RADIUS);
    const middle = contours.findIndex(([points]) => points[0][2] === CENTER[2]);

    addRtStructLikeSegmentation('cutsAxial', { 1: contours });
    await showContours('cutsAxial', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.sagittal);
    await waitForShownContours(panes.coronal);
    await renderAndWait(panes.axial);
    await nextFrames();

    const shown = shownContours(panes.axial);

    expect(shown.length).withContext('contours of the axial slice').toBe(1);
    expect(shown[0].data.contour.polyline).toEqual(contours[middle][0]);
    expect(
      contourAnnotations(panes.axial).filter(
        (contour) =>
          Math.abs(dot(contour.metadata.viewPlaneNormal, [0, 0, 1])) > 0.99
      ).length
    )
      .withContext('axial contours: the originals only')
      .toBe(contours.length);
  }, 60000);

  it('fires ANNOTATION_RENDERED once for each draw of a pane that shows the contours or their cut, and none for a pane that draws none', async function () {
    const series = await createSeries({ id: 'contourCutsEvent', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const events = { axial: 0, sagittal: 0, coronal: 0 };
    const listeners = Object.keys(events).map((orientation) => {
      const listener = () => events[orientation]++;

      panes[orientation].element.addEventListener(
        csToolsEnums.Events.ANNOTATION_RENDERED,
        listener
      );

      return () =>
        panes[orientation].element.removeEventListener(
          csToolsEnums.Events.ANNOTATION_RENDERED,
          listener
        );
    });
    const drawOnce = async (viewports) => {
      await settle(panes.sagittal);
      Object.keys(events).forEach((orientation) => (events[orientation] = 0));
      csTools3d.utilities.triggerAnnotationRender(viewports);
      await nextFrames();
      await nextFrames();

      return { ...events };
    };

    addRtStructLikeSegmentation('cutsEvent', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsEvent', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.sagittal);
    await waitForShownContours(panes.coronal);

    expect(shownContours(panes.axial).length).toBe(1);
    expect(await drawOnce([panes.axial, panes.sagittal, panes.coronal]))
      .withContext('one draw of each pane')
      .toEqual({ axial: 1, sagittal: 1, coronal: 1 });

    await moveToPoint(panes.sagittal, worldOfVoxel(series, [5, 24, 12]));
    await settle(panes.sagittal);
    expect(shownContours(panes.sagittal).length).toBe(0);
    expect(await drawOnce([panes.sagittal]))
      .withContext('a draw of a sagittal slice outside the sphere')
      .toEqual({ axial: 0, sagittal: 0, coronal: 0 });

    listeners.forEach((removeListener) => removeListener());
  }, 60000);

  it('follows a scroll of the sagittal pane with the cut of each slice, and keeps the annotation state bounded over 50 scrolls', async function () {
    const series = await createSeries({ id: 'contourCutsScroll', size: SIZE });
    const panes = await createMpr(renderingEngine, series);

    addRtStructLikeSegmentation('cutsScroll', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsScroll', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.sagittal);
    await waitForShownContours(panes.coronal);

    const countBefore = contourAnnotations(panes.sagittal).length;
    const sagittal = panes.sagittal;
    const tasks = countWorkerTasks();
    let shownSlices = 0;

    for (let step = 0; step < 50; step++) {
      const delta = step % 20 < 10 ? 1 : -1;

      await sagittal.scroll(delta);
      await settle(sagittal);

      const x = sagittal.getViewReference().cameraFocalPoint[0];
      const shown = shownContours(sagittal);
      const insideSphere = Math.abs(x - CENTER[0]) < RADIUS - 1;

      shown.forEach((contour) =>
        contour.data.contour.polyline.forEach((point) =>
          expect(Math.abs(point[0] - x))
            .withContext(`cut at x = ${x}`)
            .toBeLessThan(0.6)
        )
      );
      if (insideSphere) {
        expect(shown.length).withContext(`cut at x = ${x}`).toBe(1);
        shownSlices++;
      }
    }

    expect(shownSlices).toBeGreaterThan(0);
    expect(contourAnnotations(sagittal).length)
      .withContext('annotations after 50 scrolls')
      .toBeLessThanOrEqual(countBefore);
    expect(tasks).withContext('worker tasks of 50 scrolls').toEqual({});
  }, 120000);

  it('converts the contours of a segment once for every pane, and again when they change', async function () {
    const series = await createSeries({ id: 'contourCutsOnce', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const tasks = countWorkerTasks();

    addRtStructLikeSegmentation('cutsOnce', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsOnce', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.sagittal);
    await waitForShownContours(panes.coronal);

    expect(tasks.convertContourToSurface).withContext('conversions').toBe(1);
    expect(tasks.cutSurfacesIntoPlanes)
      .withContext('shared cut of both planes')
      .toBe(1);

    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      'cutsOnce'
    );
    await waitFor(() => tasks.convertContourToSurface === 2, 15000);
    await waitForShownContours(panes.sagittal);
    await waitForShownContours(panes.coronal);
    await settle(panes.sagittal);

    expect(tasks.convertContourToSurface)
      .withContext('conversions after a change of the contours')
      .toBe(2);
    expectCutOfTheSphere(panes.sagittal, CENTER, RADIUS);
    expectCutOfTheSphere(panes.coronal, CENTER, RADIUS);
  }, 60000);

  it('converts each structure once when the RTSTRUCT is loaded in the sagittal pane and hydrated into every pane while it converts, as OHIF does', async function () {
    const series = await createSeries({ id: 'contourCutsHydrate', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const tasks = countWorkerTasks();

    addRtStructLikeSegmentation('cutsHydrate', HYDRATED_STRUCTURES);
    await showContours('cutsHydrate', [panes.sagittal]);
    await waitFor(() => tasks.convertContourToSurface >= 1, 15000);

    const sagittal = await hydrate(
      renderingEngine,
      series,
      panes,
      'cutsHydrate'
    );

    await waitForSegments(sagittal, [1, 2]);
    await waitForSegments(panes.coronal, [1]);

    expect(tasks.convertContourToSurface)
      .withContext('conversions of the two structures')
      .toBe(2);
    expect(segmentsShown(sagittal)).toEqual([1, 2]);
    expect(segmentsShown(panes.coronal)).toEqual([1]);
  }, 60000);

  it('converts each structure once when the RTSTRUCT is hydrated after its cut is drawn in the pane it was loaded in, and the segmentation changes', async function () {
    const series = await createSeries({ id: 'contourCutsLate', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const tasks = countWorkerTasks();

    addRtStructLikeSegmentation('cutsLate', HYDRATED_STRUCTURES);
    await showContours('cutsLate', [panes.sagittal]);
    await waitForSegments(panes.sagittal, [1, 2]);
    segmentation.updateSegmentations([
      { segmentationId: 'cutsLate', payload: { label: 'Hydrated' } },
    ]);

    const sagittal = await hydrate(renderingEngine, series, panes, 'cutsLate');

    await waitForSegments(sagittal, [1, 2]);
    await waitForSegments(panes.coronal, [1]);
    segmentation.updateSegmentations([
      { segmentationId: 'cutsLate', payload: { label: 'Renamed' } },
    ]);
    await panes.coronal.scroll(1);
    await settle(panes.coronal);
    await panes.coronal.scroll(-1);
    await settle(panes.coronal);

    expect(tasks.convertContourToSurface)
      .withContext('conversions of the two structures')
      .toBe(2);
    expect(segmentsShown(sagittal)).toEqual([1, 2]);
    expect(segmentsShown(panes.coronal)).toEqual([1]);
  }, 60000);

  it('shows the cut of each structure as soon as its surface is made, cuts each surface once per plane, and removes no cut meanwhile', async function () {
    const series = await createSeries({ id: 'contourCutsEach', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const workerManager = getWebWorkerManager();
    const executeTask = workerManager.executeTask.bind(workerManager);
    const largest = sphereContours(CENTER, RADIUS).flat(2).length;
    const cutSurfaces = [];
    const removed = [];
    let releaseLargest;
    const largestHeld = new Promise((resolve) => (releaseLargest = resolve));

    spyOn(workerManager, 'executeTask').and.callFake(
      (worker, task, args, ...rest) => {
        if (task === 'cutSurfacesIntoPlanes') {
          for (const planes of args.planesByView) {
            const normal = planes[0].planes[0].normal.map(Math.round);
            args.surfacesInfo.forEach(({ segmentIndex }) =>
              cutSurfaces.push(`${normal}|${segmentIndex}`)
            );
          }
        }

        const points = args?.numPointsArray?.reduce((sum, n) => sum + n, 0);

        return task === 'convertContourToSurface' && points === largest
          ? largestHeld.then(() => executeTask(worker, task, args, ...rest))
          : executeTask(worker, task, args, ...rest);
      }
    );
    const onRemoved = (evt) => removed.push(evt.detail.annotation);
    cornerstone3D.eventTarget.addEventListener(
      csToolsEnums.Events.ANNOTATION_REMOVED,
      onRemoved
    );

    addRtStructLikeSegmentation('cutsEach', HYDRATED_STRUCTURES);
    await showContours('cutsEach', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForSegments(panes.sagittal, [2]);

    expect(segmentsShown(panes.coronal))
      .withContext('the coronal plane does not cross the small structure')
      .toEqual([]);

    releaseLargest();
    await waitForSegments(panes.sagittal, [1, 2]);
    await waitForSegments(panes.coronal, [1]);
    cornerstone3D.eventTarget.removeEventListener(
      csToolsEnums.Events.ANNOTATION_REMOVED,
      onRemoved
    );

    expect(removed.length).withContext('cut annotations removed').toBe(0);
    expect([...cutSurfaces].sort())
      .withContext('surfaces cut, by plane')
      .toEqual([...new Set(cutSurfaces)].sort());
    expect(new Set(cutSurfaces).size).toBe(4);
  }, 60000);

  it('cuts the surface of the Surface representation of the segmentation, with no conversion', async function () {
    const series = await createSeries({ id: 'contourCutsSurface', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const tasks = countWorkerTasks();
    const [min, max] = [
      [CENTER[0] - 4, CENTER[1] - 6, CENTER[2] - 5],
      [CENTER[0] + 4, CENTER[1] + 6, CENTER[2] + 5],
    ];

    addRtStructLikeSegmentation('cutsSurface', {
      1: sphereContours(CENTER, RADIUS),
    });
    createBoxSurface('cutsSurfaceBox', min, max);
    segmentation.state.getSegmentation(
      'cutsSurface'
    ).representationData.Surface = {
      geometryIds: new Map([[1, 'cutsSurfaceBox']]),
    };
    await showContours('cutsSurface', [panes.sagittal, panes.axial]);
    await waitForShownContours(panes.sagittal);

    const [cut] = shownContours(panes.sagittal);

    expect(tasks.convertContourToSurface).toBeUndefined();
    cut.data.contour.polyline.forEach((point) => {
      expect(point[1]).toBeGreaterThan(min[1] - 0.01);
      expect(point[1]).toBeLessThan(max[1] + 0.01);
      expect(point[2]).toBeGreaterThan(min[2] - 0.01);
      expect(point[2]).toBeLessThan(max[2] + 0.01);
    });
    expect(spanAlong(cut, [0, 1, 0])).toBeCloseTo(max[1] - min[1], 1);
    expect(spanAlong(cut, [0, 0, 1])).toBeCloseTo(max[2] - min[2], 1);
  }, 60000);

  it('cuts again for a pane made again under the same id, and leaves no cut of the one before', async function () {
    const series = await createSeries({ id: 'contourCutsRemount', size: SIZE });
    const panes = await createMpr(renderingEngine, series);

    addRtStructLikeSegmentation('cutsRemount', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsRemount', [panes.sagittal, panes.axial]);
    await waitForShownContours(panes.sagittal);

    const before = contourAnnotations(panes.axial).length;

    renderingEngine.disableElement(panes.sagittal.id);
    expect(contourAnnotations(panes.axial).length)
      .withContext('removing a pane cannot remove source contours')
      .toBe(before);
    expect(projectedContours(panes.sagittal, contourToolName)).toEqual([]);

    const sagittal = createNextViewport(renderingEngine, panes.sagittal.id);

    ToolGroupManager.getToolGroup(toolGroupId).addViewport(
      sagittal.id,
      renderingEngineId
    );
    await showVolume(sagittal, series, 0, {
      orientation: OrientationAxis.SAGITTAL,
    });
    await moveToPoint(sagittal, CENTER);
    await showContours('cutsRemount', [sagittal]);
    await waitForShownContours(sagittal);

    expectCutOfTheSphere(sagittal, CENTER, RADIUS);
    expect(contourAnnotations(sagittal).length).toBe(before);
  }, 60000);

  it('gives no cut on a 3D viewport, which has no slice', async function () {
    const series = await createSeries({ id: 'contourCuts3D', size: SIZE });
    const tasks = countWorkerTasks();

    testUtils.createViewports(renderingEngine, {
      viewportType: Enums.ViewportType.VOLUME_3D,
      viewportId: 'contourCuts3D',
      orientation: OrientationAxis.CORONAL,
      width: 400,
      height: 300,
      useEnableElement: true,
    });

    const viewport = renderingEngine.getViewport('contourCuts3D');

    ToolGroupManager.getToolGroup(toolGroupId).addViewport(
      viewport.id,
      renderingEngineId
    );
    cornerstone3D.displaySetRegistry.add('contourCuts3DVolume', {
      imageIds: series.imageIds,
      volumeId: series.volumeId,
    });
    await viewport.setDisplaySets({ displaySetId: 'contourCuts3DVolume' });
    addRtStructLikeSegmentation('cuts3D', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cuts3D', [viewport]);
    await settle(viewport);
    await settle(viewport);

    expect(tasks).toEqual({});
  }, 60000);

  it('draws the cut on an oblique plane the same way', async function () {
    const series = await createSeries({ id: 'contourCutsOblique', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const normal = [Math.SQRT1_2, Math.SQRT1_2, 0];

    addRtStructLikeSegmentation('cutsOblique', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsOblique', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.sagittal);

    panes.sagittal.setOrientation({
      viewPlaneNormal: normal,
      viewUp: [0, 0, 1],
    });
    await moveToPoint(panes.sagittal, CENTER);
    await waitFor(
      () =>
        shownContours(panes.sagittal).some(
          (contour) =>
            Math.abs(dot(contour.metadata.viewPlaneNormal, normal)) > 0.99
        ),
      15000
    );
    await settle(panes.sagittal);

    expectCutOfTheSphere(panes.sagittal, CENTER, RADIUS);
    expect(
      contourAnnotations(panes.sagittal).filter(
        (contour) =>
          Math.abs(dot(contour.metadata.viewPlaneNormal, [1, 0, 0])) > 0.99
      ).length
    )
      .withContext('cuts of the sagittal plane left behind')
      .toBe(0);
  }, 60000);

  it('cuts two regions of a slice into two closed paths, and a ring into its walls', async function () {
    const series = await createSeries({ id: 'contourCutsShapes', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const [front, back] = [
      [CENTER[0], CENTER[1] - 11, CENTER[2]],
      [CENTER[0], CENTER[1] + 11, CENTER[2]],
    ];
    const twoRegions = sphereContours(front, 7).map((slice, index) => [
      ...slice,
      ...sphereContours(back, 7)[index],
    ]);
    const ring = SLICE_DEPTHS.filter((z) => Math.abs(z - CENTER[2]) < 8).map(
      (z) => [circle(CENTER, 10, z), circle(CENTER, 5, z).reverse()]
    );

    addRtStructLikeSegmentation('cutsShapes', { 1: twoRegions, 2: ring });
    await showContours('cutsShapes', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForSegments(panes.sagittal, [1, 2]);
    await waitForSegments(panes.coronal, [2]);

    const bySegment = (viewport, segmentIndex) =>
      shownContours(viewport).filter(
        (contour) => contour.data.segmentation.segmentIndex === segmentIndex
      );

    expect(bySegment(panes.sagittal, 1).length)
      .withContext('two regions on the sagittal plane through both')
      .toBe(2);
    expect(bySegment(panes.sagittal, 2).length)
      .withContext('the two walls of the ring on the sagittal plane')
      .toBe(2);
    bySegment(panes.sagittal, 2).forEach((contour) =>
      contour.data.contour.polyline.forEach((point) => {
        const fromAxis = Math.abs(point[1] - CENTER[1]);
        const [firstZ, lastZ] = [ring[0][0][0][2], ring.at(-1)[0][0][2]];

        expect(point[2]).toBeGreaterThan(firstZ - SIZE.sliceSpacing);
        expect(point[2]).toBeLessThan(lastZ + SIZE.sliceSpacing);
        expect(fromAxis).toBeLessThan(10 + 1);
        if (point[2] >= firstZ && point[2] <= lastZ) {
          expect(fromAxis)
            .withContext('a wall of the ring')
            .toBeGreaterThan(5 - 1);
        }
      })
    );

    await moveToPoint(panes.coronal, front);
    await settle(panes.coronal);
    expect(bySegment(panes.coronal, 1).length)
      .withContext('one region on the coronal plane through the front one')
      .toBe(1);
  }, 60000);

  it('reports a conversion that fails once, by the segmentation and the reason, and draws no cut', async function () {
    const series = await createSeries({ id: 'contourCutsFail', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const warnings = [];
    const log = utilities.logger.toolsLog.getLogger(
      'tools',
      'displayTools',
      'Contour',
      'contourCuts'
    );

    spyOn(log, 'warn').and.callFake((...args) =>
      warnings.push(args.map(String).join(' '))
    );
    const workerManager = getWebWorkerManager();
    const executeTask = workerManager.executeTask.bind(workerManager);

    spyOn(workerManager, 'executeTask').and.callFake((worker, task, ...rest) =>
      task === 'convertContourToSurface'
        ? Promise.reject(new Error('no surface for these contours'))
        : executeTask(worker, task, ...rest)
    );

    addRtStructLikeSegmentation('cutsFail', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsFail', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitForShownContours(panes.axial);
    await settle(panes.sagittal);
    await panes.sagittal.scroll(1);
    await settle(panes.sagittal);
    await panes.coronal.scroll(1);
    await settle(panes.coronal);

    const reports = warnings.filter(
      (text) =>
        text.includes('cutsFail') &&
        text.includes('no surface for these contours')
    );

    expect(reports.length).withContext(warnings.join('\n')).toBe(1);
    expect(shownContours(panes.sagittal).length).toBe(0);
  }, 60000);

  it('cuts the contours for a stack whose images do not lie in their plane', async function () {
    const sagittalPlane = {
      origin: [CENTER[0] + 6, 5, 66],
      rowCosines: [0, 1, 0],
      columnCosines: [0, 0, -1],
    };
    const series = await createSeries({
      id: 'contourCutsSagittalStack',
      plane: sagittalPlane,
      size: { ...SIZE, slices: 7 },
    });
    const viewport = createNextViewport(renderingEngine, 'contourCutsStack');

    ToolGroupManager.getToolGroup(toolGroupId).addViewport(
      viewport.id,
      renderingEngineId
    );
    await showStack(viewport, series, 3);
    addRtStructLikeSegmentation('cutsStack', {
      1: sphereContours(CENTER, RADIUS),
    });
    await showContours('cutsStack', [viewport]);
    await waitForShownContours(viewport);

    expectCutOfTheSphere(viewport, CENTER, RADIUS);
  }, 60000);
});

/**
 * Records which contour annotations the contour tool draws on each viewport:
 * an annotation is drawn when the tool keeps it for the viewport and its
 * style makes it visible.
 */
function recordDrawnContours() {
  const drawn = [];
  const tool =
    ToolGroupManager.getToolGroup(toolGroupId).getToolInstance(contourToolName);
  const renderAnnotationInstance = tool.renderAnnotationInstance.bind(tool);

  spyOn(tool, 'renderAnnotationInstance').and.callFake((renderContext) => {
    drawn.push({
      viewportId: renderContext.enabledElement.viewport.id,
      annotation: renderContext.annotation,
    });
    return renderAnnotationInstance(renderContext);
  });

  return drawn;
}

/**
 * The segments of a segmentation whose contours a viewport draws at its next
 * draw.
 */
async function drawnSegments(drawn, viewport, segmentationId) {
  drawn.length = 0;
  csTools3d.utilities.triggerAnnotationRender(viewport);
  await renderAndWait(viewport);
  await nextFrames();

  return [
    ...new Set(
      drawn
        .filter(
          ({ viewportId, annotation: drawnAnnotation }) =>
            viewportId === viewport.id &&
            drawnAnnotation.data.segmentation?.segmentationId === segmentationId
        )
        .map(
          ({ annotation: drawnAnnotation }) =>
            drawnAnnotation.data.segmentation.segmentIndex
        )
    ),
  ].sort((a, b) => a - b);
}

describe('The contours of a segmentation on a pane that has no contour representation of it -- ', () => {
  let renderingEngine;
  let config;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    }).renderingEngine;
    config = getConfig();
    setConfig({ ...config, addons: { ...config.addons, polySeg } });
  });

  afterEach(function () {
    setConfig(config);
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  /**
   * Makes two panes of the series, A and B, on the same plane and slice, in
   * the mode given; the contour representation of the segmentation is added
   * to A only.
   */
  async function createPanes(id, show, orientation) {
    const series = await createSeries({ id, size: SIZE });
    const panes = {};

    for (const name of ['A', 'B']) {
      const viewport = createNextViewport(renderingEngine, `${id}-${name}`);

      ToolGroupManager.getToolGroup(toolGroupId).addViewport(
        viewport.id,
        renderingEngineId
      );
      await show(viewport, series);
      if (orientation) {
        await moveToPoint(viewport, CENTER);
      }
      panes[name] = viewport;
    }

    return panes;
  }

  /**
   * Checks what B draws while A shows the contour representation, after a
   * representation of B is added and removed, and while a segment and then
   * the representation are hidden on A. Both panes show the contours of
   * another segmentation on the slice, a sphere behind the others.
   */
  async function expectContoursOnlyWhereRepresented(panes, segmentationId) {
    const { A, B } = panes;
    const otherId = `${segmentationId}Other`;

    addRtStructLikeSegmentation(otherId, {
      1: sphereContours([CENTER[0], CENTER[1] - 14, CENTER[2]], 4),
    });
    await showContours(otherId, [A, B]);
    await waitForSegments(A, [1]);
    await waitForSegments(B, [1]);
    await showContours(segmentationId, [A]);
    await waitFor(
      () =>
        shownContours(A).some(
          (contour) =>
            contour.data.segmentation.segmentationId === segmentationId &&
            contour.data.segmentation.segmentIndex === 2
        ) &&
        shownContours(A).some(
          (contour) =>
            contour.data.segmentation.segmentationId === segmentationId &&
            contour.data.segmentation.segmentIndex === 1
        ),
      15000
    );

    const drawn = recordDrawnContours();

    expect(await drawnSegments(drawn, B, otherId))
      .withContext('B, the other segmentation')
      .toEqual([1]);

    expect(await drawnSegments(drawn, A, segmentationId)).toEqual([1, 2]);
    expect(await drawnSegments(drawn, B, segmentationId))
      .withContext('B, with no representation')
      .toEqual([]);

    await showContours(segmentationId, [B]);
    expect(await drawnSegments(drawn, B, segmentationId))
      .withContext('B, with its representation')
      .toEqual([1, 2]);
    context.forViewport(B).configure({ collections: { [otherId]: 'edit' } });
    expect(await drawnSegments(drawn, B, segmentationId))
      .withContext('B, after its representation is removed')
      .toEqual([]);

    segmentation
      .get(segmentationId)
      .segment(2)
      .display.forViewport(A)
      .setVisible(false);
    expect(await drawnSegments(drawn, A, segmentationId))
      .withContext('A, segment 2 hidden')
      .toEqual([1]);
    expect(await drawnSegments(drawn, B, segmentationId))
      .withContext('B, segment 2 hidden on A')
      .toEqual([]);

    segmentation.get(segmentationId).display.forViewport(A).setVisible(false);
    expect(await drawnSegments(drawn, A, segmentationId))
      .withContext('A, representation hidden')
      .toEqual([]);
    expect(await drawnSegments(drawn, B, segmentationId))
      .withContext('B, representation hidden on A')
      .toEqual([]);
  }

  it('draws them in volume mode only on the pane that has the representation, as 5.18.3 did', async function () {
    const panes = await createPanes(
      'contourFilterVolume',
      (viewport, series) =>
        showVolume(viewport, series, 0, {
          orientation: OrientationAxis.AXIAL,
        }),
      true
    );

    addRtStructLikeSegmentation('filterVolume', {
      1: sphereContours(CENTER, RADIUS),
      2: sphereContours([CENTER[0], CENTER[1] + 13, CENTER[2]], 5),
    });
    await expectContoursOnlyWhereRepresented(panes, 'filterVolume');
  }, 60000);

  it('draws them in stack mode only on the pane that has the representation', async function () {
    const middle = SLICE_DEPTHS.indexOf(CENTER[2]);
    const panes = await createPanes(
      'contourFilterStack',
      (viewport, series) => showStack(viewport, series, middle),
      false
    );

    addRtStructLikeSegmentation('filterStack', {
      1: sphereContours(CENTER, RADIUS),
      2: sphereContours([CENTER[0], CENTER[1] + 13, CENTER[2]], 5),
    });
    await expectContoursOnlyWhereRepresented(panes, 'filterStack');
  }, 60000);

  it('draws the cut of the contours only on the pane of the other plane that has the representation', async function () {
    const panes = await createPanes(
      'contourFilterCut',
      (viewport, series) =>
        showVolume(viewport, series, 0, {
          orientation: OrientationAxis.SAGITTAL,
        }),
      true
    );

    addRtStructLikeSegmentation('filterCut', HYDRATED_STRUCTURES);
    await expectContoursOnlyWhereRepresented(panes, 'filterCut');
  }, 60000);
});

const CUTS_COMPLETED = csToolsEnums.Events.SEGMENTATION_CONTOUR_CUTS_COMPLETED;

/**
 * Three structures of different sizes that the sagittal plane through the
 * centre crosses, and of which the coronal plane through the centre crosses
 * the largest only.
 */
const THREE_STRUCTURES = {
  1: sphereContours(CENTER, RADIUS),
  2: sphereContours([CENTER[0], CENTER[1] + 13, CENTER[2]], 5),
  3: sphereContours([CENTER[0], CENTER[1] - 13, CENTER[2]], 3.5),
};

/** The number of contour points of the largest structure. */
const LARGEST_POINTS = THREE_STRUCTURES[1].flat(2).length;

/**
 * Whether the svg layer of a viewport holds a drawn node of each contour
 * that the contour tool shows on it.
 */
function isEveryShownContourDrawn(viewport) {
  const caches = Object.values(csTools3d.state.svgNodeCache);

  return shownContours(viewport).every(({ annotationUID }) =>
    caches.some((cache) =>
      Object.entries(cache).some(
        ([key, node]) =>
          key.startsWith(`${annotationUID}::`) &&
          viewport.element.contains(node.domRef)
      )
    )
  );
}

/**
 * Records each SEGMENTATION_CONTOUR_CUTS_COMPLETED of a segmentation, with
 * the state, the segments shown and whether they are drawn on its viewport
 * at that moment.
 */
function recordCutsCompleted(segmentationId, panes) {
  const events = [];
  const listener = (evt) => {
    const { detail } = evt;
    const viewport = Object.values(panes).find(
      (pane) => pane.id === detail.viewportId
    );

    if (detail.segmentationId !== segmentationId) {
      return;
    }

    events.push({
      ...detail,
      state: segmentation.getContourCutsState(
        detail.viewportId,
        segmentationId
      ),
      shown: viewport && segmentsShown(viewport),
      drawn: viewport && isEveryShownContourDrawn(viewport),
    });
  };

  cornerstone3D.eventTarget.addEventListener(CUTS_COMPLETED, listener);

  return {
    of: (viewport) =>
      events.filter(({ viewportId }) => viewportId === viewport.id),
    stop: () =>
      cornerstone3D.eventTarget.removeEventListener(CUTS_COMPLETED, listener),
  };
}

/**
 * Holds the conversion of the largest structure until `release` is called,
 * and makes the conversion of the segments whose number of points is in
 * `failing` fail.
 */
function holdLargestConversion(failing = []) {
  const workerManager = getWebWorkerManager();
  const executeTask = workerManager.executeTask.bind(workerManager);
  let release;
  const held = new Promise((resolve) => (release = resolve));

  spyOn(workerManager, 'executeTask').and.callFake(
    (worker, task, args, ...rest) => {
      const points = args?.numPointsArray?.reduce((sum, n) => sum + n, 0);

      if (task === 'convertContourToSurface' && failing.includes(points)) {
        return Promise.reject(new Error('no surface for these contours'));
      }

      return task === 'convertContourToSurface' && points === LARGEST_POINTS
        ? held.then(() => executeTask(worker, task, args, ...rest))
        : executeTask(worker, task, args, ...rest);
    }
  );

  return () => release();
}

/** Lets the events of the next few frames come. */
async function quietFrames(viewports) {
  for (const viewport of viewports) {
    await settle(viewport);
  }
  await nextFrames();
  await nextFrames();
}

describe('The end of the cuts of a contour segmentation on the panes of an MPR -- ', () => {
  let renderingEngine;
  let config;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    }).renderingEngine;
    config = getConfig();
    setConfig({ ...config, addons: { ...config.addons, polySeg } });
  });

  afterEach(function () {
    setConfig(config);
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: [toolGroupId],
    });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  // See docs/contribute/karma-tests.md for the fixture. No study data is
  // downloaded by the normal suite. Use synthetic CT pixels on the
  // matching 512 × 512 × 262 grid to isolate geometry and rendering.
  if (globalThis.__karma__?.config?.rtBenchmark) {
    it('projects the OHIF RTSTRUCT once across three panes during image loading', async function () {
      const response = await fetch(
        '/base/node_modules/.cache/cs3d-rtstruct.json'
      );
      if (!response.ok) throw new Error('Missing RTSTRUCT benchmark fixture');
      const [instance] = await response.json();
      const structures = {};
      let count = 0;
      for (const roi of instance['30060039'].Value) {
        const contours = roi['30060040']?.Value;
        if (!contours?.length) continue;
        const index = roi['30060084'].Value[0];
        structures[index] = contours.map((c) => {
          const points = c['30060050'].Value;
          count++;
          return [
            Array.from({ length: points.length / 3 }, (_, i) =>
              points.slice(i * 3, i * 3 + 3)
            ),
          ];
        });
      }
      expect(Object.keys(structures).length).toBe(31);
      expect(count).toBe(2265);
      const id = 'ohif-rt';
      const series = await createSeries({
        id,
        plane: { ...STRAIGHT_PLANE, origin: [-175, -108, -183] },
        size: {
          rows: 512,
          columns: 512,
          slices: 262,
          columnSpacing: 0.68359375,
          rowSpacing: 0.68359375,
          sliceSpacing: 1,
        },
      });
      const panes = await createMpr(renderingEngine, series, [0, 67, -52]);
      const viewports = Object.values(panes);
      const raw = [];
      const api = {
        ...polySeg,
        extractContourData(maps) {
          const cuts = polySeg.extractContourData(maps);
          raw.push(cuts);
          return cuts;
        },
      };
      setConfig({ ...getConfig(), addons: { polySeg: api } });
      const warm = !!globalThis.__karma__?.config?.rtWarm;
      if (warm) {
        // Load Karma's shared worker bundle before the timer. The first
        // real conversion still initializes WASM and no geometry is cached.
        polySeg.init();
        await getWebWorkerManager().executeTask('polySeg', 'getSurfacesAABBs', {
          surfacesInfo: [],
        });
      }
      const duration = {};
      const tasks = countWorkerTasks(duration);
      const complete = {};
      const first = {};
      const progress = {};
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      // Record publication on the visible slices separately from completion
      // of every cut. A completed plane must already have its SVG nodes.
      const listeners = [panes.sagittal, panes.coronal].map((v) => {
        const listener = () => {
          const count = projectedContours(v, contourToolName).length;
          if (!count) return;
          if (first[v.id] === undefined && isEveryShownContourDrawn(v))
            first[v.id] = elapsed();
          const marks = (progress[v.id] ??= []);
          if (marks.at(-1)?.[0] !== count) marks.push([count, elapsed()]);
        };
        v.element.addEventListener(
          csToolsEnums.Events.ANNOTATION_RENDERED,
          listener
        );
        return () =>
          v.element.removeEventListener(
            csToolsEnums.Events.ANNOTATION_RENDERED,
            listener
          );
      });
      function onDone({ detail }) {
        if (detail.segmentationId !== id) return;
        expect(detail.failedSegmentIndices).toEqual([]);
        complete[detail.viewportId] = elapsed();
      }
      cornerstone3D.eventTarget.addEventListener(CUTS_COMPLETED, onDone);
      try {
        addRtStructLikeSegmentation(id, structures);
        const added = elapsed();
        await showContours(id, viewports);
        for (let i = 0; i < 2; i++) {
          await nextFrames();
          cornerstone3D.triggerEvent(
            cornerstone3D.eventTarget,
            Enums.Events.IMAGE_VOLUME_MODIFIED,
            {
              FrameOfReferenceUID: 'bothModesFrame',
              volumeId: series.volumeId,
            }
          );
          csTools3d.utilities.triggerAnnotationRenderForToolGroupIds([
            toolGroupId,
          ]);
          await renderAndWait(panes.axial);
        }
        await waitFor(() => Object.keys(complete).length === 3, 60000);
        expect(tasks.convertContourToSurface).toBe(31);
        const shown = viewports.map((v) => shownContours(v).length);
        expect(shown.every((n) => n > 0)).toBeTrue();
        expect(viewports.every(isEveryShownContourDrawn)).toBeTrue();
        expect(first[panes.sagittal.id]).toBeDefined();
        expect(first[panes.coronal.id]).toBeDefined();
        // Verify sections away from the three displayed planes too.
        let sections = 0;
        for (const cuts of raw)
          for (const viewport of [panes.sagittal, panes.coronal]) {
            sections += polySeg.createContourAnnotations(cuts, {
              viewport,
              segmentationId: id,
            }).length;
          }
        expect(sections).toBeGreaterThan(count);
        // A worker may return the segments in a different order. Compare all
        // coordinates and cell connectivity, including off-screen slices.
        const parts = [];
        for (const group of raw)
          for (const [segment, cuts] of group)
            for (const cut of cuts)
              parts.push(
                JSON.stringify([
                  segment,
                  cut.sliceIndex,
                  cut.numberOfCells,
                  Array.from(cut.points),
                  Array.from(cut.lines),
                ])
              );
        const encoded = new TextEncoder().encode(parts.sort().join('\\n'));
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', encoded)),
          (b) => b.toString(16).padStart(2, '0')
        ).join('');
        console.log(
          'RTSTRUCT ' +
            JSON.stringify({
              warm,
              count,
              added,
              tasks,
              duration,
              first,
              progress,
              complete,
              shown,
              sections,
              digest,
            })
        );
      } finally {
        listeners.forEach((remove) => remove());
        cornerstone3D.eventTarget.removeEventListener(CUTS_COMPLETED, onDone);
      }
    }, 90000);
  }

  it('fires SEGMENTATION_CONTOUR_CUTS_COMPLETED once per pane after the last cut of three structures, not before, and gives the state before, during and after', async function () {
    const series = await createSeries({ id: 'cutsCompleted', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const releaseLargest = holdLargestConversion();
    const record = recordCutsCompleted('cutsCompleted', panes);
    const state = (viewport) =>
      segmentation.getContourCutsState(viewport.id, 'cutsCompleted');

    addRtStructLikeSegmentation('cutsCompleted', THREE_STRUCTURES);

    expect(state(panes.sagittal))
      .withContext('before the representation is added')
      .toBe('complete');

    await showContours('cutsCompleted', [panes.sagittal]);

    expect(state(panes.sagittal))
      .withContext('before the representation is rendered')
      .toBe('pending');

    await showContours('cutsCompleted', [panes.axial, panes.coronal]);
    await waitForSegments(panes.sagittal, [2, 3]);
    await quietFrames([panes.sagittal, panes.coronal]);

    expect(record.of(panes.sagittal).length)
      .withContext('sagittal events while the largest converts')
      .toBe(0);
    expect(record.of(panes.coronal).length)
      .withContext('coronal events while the largest converts')
      .toBe(0);
    expect(state(panes.sagittal)).toBe('pending');
    expect(state(panes.coronal)).toBe('pending');
    expect(state(panes.axial))
      .withContext('the axial pane needs no cut')
      .toBe('complete');

    releaseLargest();
    await waitFor(
      () =>
        record.of(panes.sagittal).length > 0 &&
        record.of(panes.coronal).length > 0,
      20000
    );
    await quietFrames([panes.sagittal, panes.coronal, panes.axial]);
    record.stop();

    const [sagittal] = record.of(panes.sagittal);
    const [coronal] = record.of(panes.coronal);

    expect(record.of(panes.sagittal).length).toBe(1);
    expect(record.of(panes.coronal).length).toBe(1);
    expect(sagittal.segmentIndices).toEqual([1, 2, 3]);
    expect(sagittal.failedSegmentIndices).toEqual([]);
    expect(sagittal.state).toBe('complete');
    expect(sagittal.shown).toEqual([1, 2, 3]);
    expect(sagittal.drawn).withContext('sagittal cuts drawn').toBe(true);
    expect(coronal.segmentIndices).toEqual([1, 2, 3]);
    expect(coronal.shown).toEqual([1]);
    expect(coronal.drawn).withContext('coronal cuts drawn').toBe(true);
    expect(record.of(panes.axial).map((event) => event.segmentIndices))
      .withContext('the axial pane, in the plane of the contours')
      .toEqual([[]]);
    expect(state(panes.sagittal)).toBe('complete');
    expect(state(panes.coronal)).toBe('complete');
  }, 60000);

  it('fires nothing for a scroll, whose slices are cut already, and once again after a change of plane', async function () {
    const series = await createSeries({ id: 'cutsScrollPlane', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const record = recordCutsCompleted('cutsScrollPlane', panes);
    const state = (viewport) =>
      segmentation.getContourCutsState(viewport.id, 'cutsScrollPlane');

    addRtStructLikeSegmentation('cutsScrollPlane', THREE_STRUCTURES);
    await showContours('cutsScrollPlane', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitFor(() => record.of(panes.sagittal).length === 1, 20000);
    await quietFrames([panes.sagittal]);

    const tasks = countWorkerTasks();

    for (let step = 0; step < 6; step++) {
      await panes.sagittal.scroll(step < 3 ? 2 : -2);

      expect(state(panes.sagittal))
        .withContext(`state after scroll ${step}`)
        .toBe('complete');
      await settle(panes.sagittal);
    }
    await quietFrames([panes.sagittal]);

    expect(record.of(panes.sagittal).length)
      .withContext('events of six scrolls')
      .toBe(1);
    expect(tasks).withContext('worker tasks of six scrolls').toEqual({});

    const normal = [Math.SQRT1_2, Math.SQRT1_2, 0];

    panes.sagittal.setOrientation({
      viewPlaneNormal: normal,
      viewUp: [0, 0, 1],
    });
    await moveToPoint(panes.sagittal, CENTER);

    expect(state(panes.sagittal))
      .withContext('state while the new plane settles')
      .toBe('pending');

    await waitFor(() => record.of(panes.sagittal).length === 2, 20000);
    await quietFrames([panes.sagittal]);
    record.stop();

    const [, oblique] = record.of(panes.sagittal);

    expect(record.of(panes.sagittal).length).toBe(2);
    expect(oblique.segmentIndices).toEqual([1, 2, 3]);
    expect(oblique.drawn).toBe(true);
    expect(
      shownContours(panes.sagittal).every(
        (contour) =>
          Math.abs(dot(contour.metadata.viewPlaneNormal, normal)) > 0.99
      )
    ).toBe(true);
    expect(state(panes.sagittal)).toBe('complete');
  }, 60000);

  it('fires once again on each pane after a change of the contours, once the new cuts are drawn', async function () {
    const series = await createSeries({ id: 'cutsEdit', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const record = recordCutsCompleted('cutsEdit', panes);
    const state = (viewport) =>
      segmentation.getContourCutsState(viewport.id, 'cutsEdit');

    addRtStructLikeSegmentation('cutsEdit', THREE_STRUCTURES);
    await showContours('cutsEdit', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitFor(
      () =>
        record.of(panes.sagittal).length === 1 &&
        record.of(panes.coronal).length === 1,
      20000
    );
    await quietFrames([panes.sagittal, panes.coronal]);

    const tasks = countWorkerTasks();

    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      'cutsEdit'
    );

    expect(state(panes.sagittal))
      .withContext('state after the change of the contours')
      .toBe('pending');

    await waitFor(
      () =>
        record.of(panes.sagittal).length === 2 &&
        record.of(panes.coronal).length === 2,
      20000
    );

    expect(tasks.convertContourToSurface)
      .withContext('conversions when the event fires')
      .toBe(3);

    await quietFrames([panes.sagittal, panes.coronal, panes.axial]);
    record.stop();

    expect(record.of(panes.sagittal).length).toBe(2);
    expect(record.of(panes.coronal).length).toBe(2);
    expect(record.of(panes.sagittal)[1].segmentIndices).toEqual([1, 2, 3]);
    expect(record.of(panes.sagittal)[1].shown).toEqual([1, 2, 3]);
    expect(record.of(panes.sagittal)[1].drawn).toBe(true);
    expect(record.of(panes.coronal)[1].shown).toEqual([1]);
    expect(state(panes.sagittal)).toBe('complete');
  }, 60000);

  it('fires with the segment whose conversion failed, once the others are drawn', async function () {
    const series = await createSeries({ id: 'cutsFailed', size: SIZE });
    const panes = await createMpr(renderingEngine, series);
    const smallest = THREE_STRUCTURES[3].flat(2).length;

    holdLargestConversion([smallest])();

    const record = recordCutsCompleted('cutsFailed', panes);

    addRtStructLikeSegmentation('cutsFailed', THREE_STRUCTURES);
    await showContours('cutsFailed', [
      panes.sagittal,
      panes.axial,
      panes.coronal,
    ]);
    await waitFor(() => record.of(panes.sagittal).length === 1, 20000);
    await quietFrames([panes.sagittal]);
    record.stop();

    const [sagittal] = record.of(panes.sagittal);

    expect(sagittal.segmentIndices).toEqual([1, 2]);
    expect(sagittal.failedSegmentIndices).toEqual([3]);
    expect(sagittal.shown).toEqual([1, 2]);
    expect(sagittal.drawn).toBe(true);
    expect(
      segmentation.getContourCutsState(panes.sagittal.id, 'cutsFailed')
    ).toBe('complete');
  }, 60000);
});
