import * as cornerstone3D from '@cornerstonejs/core';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import * as csTools3d from '../src/index';
import * as polySeg from '../../polymorphic-segmentation/src/index';
import * as testUtils from '../../../utils/test/testUtils';
import { getConfig, setConfig } from '../src/config';
import { getSurfaceActorEntry } from '../src/stateManagement/segmentation/helpers';
import { getSurfaceSlicePropEntry } from '../src/tools/displayTools/Surface/surfaceSliceProps';
import {
  createNextViewport,
  createSeries,
  renderAndWait,
  showStack,
  showVolume,
  waitFor,
  worldOfVoxel,
} from '../../core/test/utils/planarSeriesBothModes';

const { utilities, Enums, geometryLoader, cache, eventTarget, volumeLoader } =
  cornerstone3D;
const { GeometryType } = Enums;
const { segmentation, Enums: csToolsEnums } = csTools3d;
const { Surface, Labelmap } = csToolsEnums.SegmentationRepresentations;

const renderingEngineId = utilities.uuidv4();
const segmentationId = 'surfacePlanarNextSegmentation';
const geometryId = 'surfacePlanarNextSphere';

/** A series of 40 by 40 by 20 voxels of 1 mm, from z = 20 to z = 39. */
const SIZE = {
  rows: 40,
  columns: 40,
  slices: 20,
  columnSpacing: 1,
  rowSpacing: 1,
  sliceSpacing: 1,
};

/** The centre and the radius of the sphere of the segmentation, in mm. */
const CENTER = [10, 25, 30];
const RADIUS = 8;

/** The shift along x, in mm, of the points of the sphere in an edit. */
const MOVE_X = 10;

/** A channel that differs by more than this marks a pixel of the surface. */
const CHANNEL_THRESHOLD = 40;

/**
 * The least number of line pixels expected for an intersecting plane.
 */
const MIN_CUT_PIXELS = 20;

/** The share by which the area of a disk of the stack may differ. */
const AREA_TOLERANCE = 0.2;

/**
 * The colour of the actor of the surface of segment 1 that
 * `getSurfaceActorEntry` gave on the legacy volume viewport and on the legacy
 * stack viewport, read on commit 58914567b: the colour of the segment, 221,
 * 84, 84, over 255. The entry there had a string uid, the representation UID
 * of the segment and the actor that the renderer drew. It stayed, with a
 * hidden actor, while the segment was hidden, and it was undefined for a
 * segment without a surface and after the representation was removed.
 */
const LEGACY_SEGMENT_1_COLOR = [
  0.8666666666666667, 0.32941176470588235, 0.32941176470588235,
];

/** The image indexes that the tests visit, by mode. */
const VISITS = {
  volume: [10, 14, 3, 19, 0, 10],
  stack: [10, 15, 0, 19, 4, 10],
};

/**
 * Adds a segmentation whose Surface representation is a closed sphere of
 * radius `RADIUS` around `CENTER`, in the frame of the test series.
 */
function addSphereSegmentation() {
  const sphere = vtkSphereSource.newInstance({
    center: CENTER,
    radius: RADIUS,
    phiResolution: 24,
    thetaResolution: 24,
  });

  sphere.update();

  const polyData = sphere.getOutputData();

  geometryLoader.createAndCacheGeometry(geometryId, {
    type: GeometryType.SURFACE,
    geometryData: {
      id: geometryId,
      color: [255, 0, 0],
      frameOfReferenceUID: 'bothModesFrame',
      points: Array.from(polyData.getPoints().getData()),
      polys: Array.from(polyData.getPolys().getData()),
      segmentIndex: 1,
    },
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      representation: {
        type: Surface,
        data: { geometryIds: new Map([[1, geometryId]]) },
      },
    },
  ]);
}

/** The props of the renderer that are not the actors of a display set. */
function surfaceProps(viewport) {
  const ownActors = viewport.getActors().map(({ actor }) => actor);

  return viewport
    .getRenderer()
    .getActors()
    .filter((actor) => !ownActors.includes(actor));
}

/** The pixels of the canvas of the viewport. */
function pictureOf(viewport) {
  const canvas = viewport.getCanvas();

  return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    .data;
}

/**
 * The pixels of the canvas that differ from a picture taken before, as
 * points in CSS pixels of the canvas.
 */
function changedPixels(viewport, before) {
  const canvas = viewport.getCanvas();
  const scale = canvas.width / canvas.clientWidth;
  const now = pictureOf(viewport);
  const points = [];

  for (let i = 0; i < now.length; i += 4) {
    if (
      Math.abs(now[i] - before[i]) > CHANNEL_THRESHOLD ||
      Math.abs(now[i + 1] - before[i + 1]) > CHANNEL_THRESHOLD ||
      Math.abs(now[i + 2] - before[i + 2]) > CHANNEL_THRESHOLD
    ) {
      const pixel = i / 4;

      points.push([
        ((pixel % canvas.width) + 0.5) / scale,
        (Math.floor(pixel / canvas.width) + 0.5) / scale,
      ]);
    }
  }

  return { points, scale };
}

/**
 * The height of the centre of the sphere above the slice on display, toward
 * the viewer: the view plane normal points from the slice to the viewer.
 */
function heightOfCenter(viewport) {
  const { cameraFocalPoint, viewPlaneNormal } = viewport.getViewReference();

  return [0, 1, 2].reduce(
    (sum, axis) =>
      sum + (CENTER[axis] - cameraFocalPoint[axis]) * viewPlaneNormal[axis],
    0
  );
}

/** The CSS pixels of the canvas for one millimetre of the slice. */
function pixelsPerMillimetre(viewport, series) {
  const [x0, y0] = viewport.worldToCanvas(worldOfVoxel(series, [0, 0, 0]));
  const [x1, y1] = viewport.worldToCanvas(worldOfVoxel(series, [10, 0, 0]));

  return Math.hypot(x1 - x0, y1 - y0) / 10;
}

/** Shows the image of an index and resolves when it is drawn. */
async function moveTo(viewport, imageIdIndex) {
  await viewport.setImageIdIndex(imageIdIndex);
  await waitFor(() => viewport.getCurrentImageIdIndex() === imageIdIndex);
  await renderAndWait(viewport);
}

/** Resolves after two animation frames. */
function twoFrames() {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  );
}

/** Takes a picture of each slice that the test visits, before the surface. */
async function picturesBefore(viewport, visits) {
  const pictures = {};

  for (const imageIdIndex of visits) {
    await moveTo(viewport, imageIdIndex);
    pictures[imageIdIndex] = pictureOf(viewport);
  }

  return pictures;
}

/** Shows the Surface representation on the viewport and waits for its prop. */
async function showSurface(viewport, full = false) {
  addSphereSegmentation();
  if (full)
    csTools3d.segmentation
      .get(segmentationId)
      .display.forViewport(viewport)
      .setStyle({ renderFullSurface: true }, 'Surface');
  csTools3d.segmentation
    .get(segmentationId)
    .display.forViewport(viewport)
    .setRepresentation(Surface);
  await waitFor(() => surfaceProps(viewport).length === 1);
  await renderAndWait(viewport);
}

/**
 * A polySeg add-on that converts nothing. The default listener of a Surface
 * representation asks the add-on for an update of the surface data.
 */
function createPolySegStandIn() {
  return {
    init: () => undefined,
    canComputeRequestedRepresentation: () => false,
    updateSurfaceData: () => Promise.resolve(),
  };
}

describe('A Surface representation on a direct next planar viewport -- ', () => {
  let renderingEngine;
  let config;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderBackend: 'auto',
      renderingEngineId,
    }).renderingEngine;
    config = getConfig();
    setConfig({ ...config, addons: { polySeg: createPolySegStandIn() } });
  });

  afterEach(function () {
    setConfig(config);
    if (cache.getGeometry(geometryId)) {
      cache.removeGeometryLoadObject(geometryId);
    }
    testUtils.cleanupTestEnvironment({ renderingEngineId });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  for (const [mode, show] of [
    ['volume', showVolume],
    ['stack', showStack],
  ]) {
    it(`draws only the physical cross-section on intersecting planes during scroll with ${mode} data`, async function () {
      const series = await createSeries({
        id: 'surfacePlanarVolume',
        size: SIZE,
      });
      const viewport = createNextViewport(renderingEngine, 'surfaceVolume');

      await show(viewport, series, 10);

      const visits = VISITS[mode];
      const before = await picturesBefore(viewport, visits);
      let cuts = 0;
      let misses = 0;

      await showSurface(viewport);

      expect(viewport.getCurrentMode()).toBe(mode);

      for (const imageIdIndex of visits) {
        await moveTo(viewport, imageIdIndex);

        const height = heightOfCenter(viewport);
        const { points } = changedPixels(viewport, before[imageIdIndex]);
        const geometry = surfaceProps(viewport)[0].getMapper().getInputData();
        const coordinates = geometry.getPoints().getData();
        const z = viewport.getViewReference().cameraFocalPoint[2];
        expect(
          coordinates.every((v, i) => i % 3 !== 2 || Math.abs(v - z) < 1e-4)
        ).toBe(true);

        if (Math.abs(height) > RADIUS + 0.5) {
          misses += 1;
          expect(points.length).toBe(0);
          continue;
        }

        if (Math.abs(height) > RADIUS - 0.5) {
          continue;
        }

        cuts += 1;

        const cutRadius = Math.sqrt(RADIUS * RADIUS - height * height);
        const millimetre = pixelsPerMillimetre(viewport, series);
        const [cx, cy] = viewport.worldToCanvas(CENTER);
        const radii = points.map(
          ([x, y]) => Math.hypot(x - cx, y - cy) / millimetre
        );

        expect(points.length)
          .withContext('pixels on image ' + imageIdIndex + ' height ' + height)
          .toBeGreaterThan(MIN_CUT_PIXELS);
        expect(Math.min(...radii)).toBeGreaterThan(cutRadius - 1.5);
        expect(Math.max(...radii)).toBeLessThan(cutRadius + 1);
      }

      expect(cuts).toBeGreaterThanOrEqual(3);
      expect(misses).toBeGreaterThanOrEqual(2);
    });
  }

  it('draws the whole surface when explicitly requested and hides it behind the image during scroll', async function () {
    const series = await createSeries({ id: 'surfacePlanarStack', size: SIZE });
    const viewport = createNextViewport(renderingEngine, 'surfaceStack');

    await showStack(viewport, series, 10);

    const visits = VISITS.stack;
    const before = await picturesBefore(viewport, visits);
    let shown = 0;
    let hidden = 0;

    await showSurface(viewport, true);

    expect(viewport.getCurrentMode()).toBe('stack');

    for (const imageIdIndex of visits) {
      await moveTo(viewport, imageIdIndex);

      const height = heightOfCenter(viewport);
      const { points, scale } = changedPixels(viewport, before[imageIdIndex]);
      const diskRadius =
        height >= 0
          ? RADIUS
          : height > -RADIUS
            ? Math.sqrt(RADIUS * RADIUS - height * height)
            : 0;

      if (!diskRadius) {
        hidden += 1;
        expect(points.length).toBe(0);
        continue;
      }

      shown += 1;

      const radiusInPixels =
        diskRadius * pixelsPerMillimetre(viewport, series) * scale;
      const area = Math.PI * radiusInPixels * radiusInPixels;
      const [cx, cy] = viewport.worldToCanvas(CENTER);
      const centre = points
        .reduce(([sx, sy], [x, y]) => [sx + x, sy + y], [0, 0])
        .map((sum) => sum / points.length);

      expect(points.length).toBeGreaterThan(area * (1 - AREA_TOLERANCE));
      expect(points.length).toBeLessThan(area * (1 + AREA_TOLERANCE));
      expect(Math.hypot(centre[0] - cx, centre[1] - cy)).toBeLessThan(2);
    }

    expect(shown).toBeGreaterThanOrEqual(3);
    expect(hidden).toBeGreaterThanOrEqual(1);
  });

  it('draws the cut of new surface data whose arrays have the same lengths as before, in volume mode', async function () {
    const series = await createSeries({
      id: 'surfacePlanarMoved',
      size: SIZE,
    });
    const viewport = createNextViewport(renderingEngine, 'surfaceMoved');

    await showVolume(viewport, series, 10);

    const [before] = Object.values(await picturesBefore(viewport, [10]));

    await showSurface(viewport);

    const surface = cache.getGeometry(geometryId).data;
    const movedCenter = [CENTER[0] + MOVE_X, CENTER[1], CENTER[2]];
    const rendered = new Promise((resolve) => {
      eventTarget.addEventListenerOnce(
        csToolsEnums.Events.SEGMENTATION_RENDERED,
        resolve
      );
    });

    surface.points = surface.points.map((value, index) =>
      index % 3 === 0 ? value + MOVE_X : value
    );
    surface.polys = surface.polys.slice();
    segmentation.triggerSegmentationEvents.triggerSegmentationModified(
      segmentationId
    );
    await rendered;
    await renderAndWait(viewport);

    const height = heightOfCenter(viewport);
    const cutRadius = Math.sqrt(RADIUS * RADIUS - height * height);
    const millimetre = pixelsPerMillimetre(viewport, series);
    const [cx, cy] = viewport.worldToCanvas(movedCenter);
    const { points } = changedPixels(viewport, before);
    const radii = points.map(
      ([x, y]) => Math.hypot(x - cx, y - cy) / millimetre
    );

    expect(Math.abs(height)).toBeLessThan(RADIUS - 0.5);
    expect(points.length).toBeGreaterThan(MIN_CUT_PIXELS);
    expect(Math.min(...radii)).toBeGreaterThan(cutRadius - 1.5);
    expect(Math.max(...radii)).toBeLessThan(cutRadius + 1);
  });

  it('draws a face appended in place to the points and the polys of the surface, in stack mode', async function () {
    const series = await createSeries({
      id: 'surfacePlanarAppended',
      size: SIZE,
    });
    const viewport = createNextViewport(renderingEngine, 'surfaceAppended');

    await showStack(viewport, series, 10);
    await showSurface(viewport, true);

    const before = pictureOf(viewport);
    const surface = cache.getGeometry(geometryId).data;
    const { viewPlaneNormal } = viewport.getViewReference();
    const corners = [
      [26, 2, 10],
      [36, 2, 10],
      [36, 12, 10],
    ].map((voxel) =>
      worldOfVoxel(series, voxel).map(
        (value, axis) => value + 2 * viewPlaneNormal[axis]
      )
    );
    const firstPoint = surface.points.length / 3;
    const rendered = new Promise((resolve) => {
      eventTarget.addEventListenerOnce(
        csToolsEnums.Events.SEGMENTATION_RENDERED,
        resolve
      );
    });

    surface.points.push(...corners.flat());
    surface.polys.push(3, firstPoint, firstPoint + 1, firstPoint + 2);
    segmentation.triggerSegmentationEvents.triggerSegmentationModified(
      segmentationId
    );
    await rendered;
    await renderAndWait(viewport);

    const millimetre = pixelsPerMillimetre(viewport, series);
    const { points, scale } = changedPixels(viewport, before);
    const area = 50 * (millimetre * scale) ** 2;
    const canvasCorners = corners.map((corner) =>
      viewport.worldToCanvas(corner)
    );
    const xs = canvasCorners.map(([x]) => x);
    const ys = canvasCorners.map(([, y]) => y);

    const outside = points.filter(
      ([x, y]) =>
        x < Math.min(...xs) - millimetre ||
        x > Math.max(...xs) + millimetre ||
        y < Math.min(...ys) - millimetre ||
        y > Math.max(...ys) + millimetre
    );

    expect(points.length).toBeGreaterThan(area * (1 - AREA_TOLERANCE));
    expect(points.length).toBeLessThan(area * (1 + AREA_TOLERANCE));
    expect(outside.length).toBe(0);
  });

  it('takes the surface out of the renderer when the representation is removed', async function () {
    const series = await createSeries({
      id: 'surfacePlanarRemove',
      size: SIZE,
    });
    const viewport = createNextViewport(renderingEngine, 'surfaceRemove');

    await showVolume(viewport, series, 10);

    const [before] = Object.values(await picturesBefore(viewport, [10]));

    await showSurface(viewport);

    expect(changedPixels(viewport, before).points.length).toBeGreaterThan(
      MIN_CUT_PIXELS
    );

    csTools3d.segmentation
      .get(segmentationId)
      .display.forViewport(viewport)
      .setVisible(false);
    await waitFor(() => surfaceProps(viewport).length === 0);
    await renderAndWait(viewport);

    expect(changedPixels(viewport, before).points.length).toBe(0);
  });

  for (const [mode, show] of [
    ['volume', showVolume],
    ['stack', showStack],
  ]) {
    it(`finds the surface of a segment with getSurfaceActorEntry in ${mode} mode, as on the legacy ${mode} viewport`, async function () {
      const series = await createSeries({
        id: `surfacePlanarEntry-${mode}`,
        size: SIZE,
      });
      const viewport = createNextViewport(renderingEngine, `entry-${mode}`);

      await show(viewport, series, 10);
      await showSurface(viewport);

      const entry = getSurfaceActorEntry(viewport.id, segmentationId, 1);

      expect(viewport.getCurrentMode()).toBe(mode);
      expect(typeof entry.uid).toBe('string');
      expect(entry.representationUID).toBe(`${segmentationId}-Surface-1`);
      expect(entry.actor).toBe(surfaceProps(viewport)[0]);
      expect(viewport.getRenderer().getActors()).toContain(entry.actor);
      expect(entry.actor.getVisibility()).toBe(true);
      expect(entry.actor.getProperty().getColor()).toEqual(
        LEGACY_SEGMENT_1_COLOR
      );
      expect(
        getSurfaceActorEntry(viewport.id, segmentationId, 2)
      ).toBeUndefined();

      csTools3d.segmentation
        .get(segmentationId)
        .segment(1)
        .display.forViewport(viewport)
        .setVisible(false);
      await waitFor(() => !entry.actor.getVisibility());

      const hiddenEntry = getSurfaceActorEntry(viewport.id, segmentationId, 1);

      expect(hiddenEntry.actor).toBe(entry.actor);
      expect(hiddenEntry.actor.getVisibility()).toBe(false);

      csTools3d.segmentation
        .get(segmentationId)
        .display.forViewport(viewport)
        .setVisible(false);
      await waitFor(() => surfaceProps(viewport).length === 0);

      expect(
        getSurfaceActorEntry(viewport.id, segmentationId, 1)
      ).toBeUndefined();
    });
  }

  it('lets the viewport go when its element is disabled: no camera listener of the surfaces and no entry stay', async function () {
    const series = await createSeries({
      id: 'surfacePlanarDisable',
      size: SIZE,
    });
    const viewport = createNextViewport(renderingEngine, 'surfaceDisable');
    const { element } = viewport;
    const added = [];
    const removed = [];
    const addEventListener = element.addEventListener.bind(element);
    const removeEventListener = element.removeEventListener.bind(element);

    await showVolume(viewport, series, 10);

    element.addEventListener = (type, listener, options) => {
      if (type === Enums.Events.CAMERA_MODIFIED) {
        added.push(listener);
      }

      addEventListener(type, listener, options);
    };
    element.removeEventListener = (type, listener, options) => {
      if (type === Enums.Events.CAMERA_MODIFIED) {
        removed.push(listener);
      }

      removeEventListener(type, listener, options);
    };

    await showSurface(viewport);

    const representationUID = `${segmentationId}-Surface-1`;

    expect(added.length).toBeGreaterThan(0);
    expect(getSurfaceSlicePropEntry(viewport, representationUID)).toBeDefined();

    renderingEngine.disableElement(viewport.id);

    added.forEach((listener) => {
      expect(removed).toContain(listener);
    });
    expect(
      getSurfaceSlicePropEntry(viewport, representationUID)
    ).toBeUndefined();
  });
});

/**
 * The voxel blocks of segment 1 and of segment 2 of the labelmap of the
 * polymorphic segmentation tests, as [first, last] index on each axis.
 */
const SEGMENT_BLOCKS = {
  1: [
    [4, 12],
    [10, 18],
    [6, 14],
  ],
  2: [
    [24, 32],
    [10, 18],
    [6, 14],
  ],
};

/** Gives each voxel of the block of a segment the value `value`. */
function fillSegmentBlock(voxelManager, segmentIndex, value) {
  const [[i0, i1], [j0, j1], [k0, k1]] = SEGMENT_BLOCKS[segmentIndex];

  for (let k = k0; k <= k1; k++) {
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        voxelManager.setAtIJK(i, j, k, value);
      }
    }
  }
}

describe('A Surface representation that the polySeg add-on computes from a labelmap, on a direct next planar viewport -- ', () => {
  const labelmapSegmentationId = 'surfacePlanarNextLabelmap';
  let renderingEngine;
  let config;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
    }).renderingEngine;
    config = getConfig();
    polySeg.init();
    setConfig({ ...config, addons: { ...config.addons, polySeg } });
  });

  afterEach(function () {
    setConfig(config);
    testUtils.cleanupTestEnvironment({ renderingEngineId });
    cornerstone3D.displaySetRegistry.clear?.();
  });

  it('takes the surface of an erased segment off the viewport, and its entry out of the geometry map, at the update', async function () {
    const series = await createSeries({
      id: 'surfacePlanarErase',
      size: SIZE,
    });
    const viewport = createNextViewport(renderingEngine, 'surfaceErase');

    await showVolume(viewport, series, 10);
    volumeLoader.createAndCacheDerivedLabelmapVolume(series.volumeId, {
      volumeId: labelmapSegmentationId,
    });

    const { voxelManager } = cache.getVolume(labelmapSegmentationId);

    fillSegmentBlock(voxelManager, 1, 1);
    fillSegmentBlock(voxelManager, 2, 2);
    segmentation.addSegmentations([
      {
        segmentationId: labelmapSegmentationId,
        representation: {
          type: Labelmap,
          data: { volumeId: labelmapSegmentationId },
        },
        segments: { 1: {}, 2: {} },
      },
    ]);
    csTools3d.segmentation
      .get(labelmapSegmentationId)
      .display.forViewport(viewport)
      .setRepresentation(Surface);
    await waitFor(() => surfaceProps(viewport).length === 2, 5000);

    const segmentIndicesOfSurface = () => [
      ...segmentation.state
        .getSegmentation(labelmapSegmentationId)
        .representationData.Surface.geometryIds.keys(),
    ];
    const propOf = (segmentIndex) =>
      getSurfaceActorEntry(viewport.id, labelmapSegmentationId, segmentIndex);
    const propOfSegment1 = propOf(1).actor;

    expect(propOf(2)).toBeDefined();
    expect(segmentIndicesOfSurface().sort()).toEqual([1, 2]);

    segmentation.removeSegment(labelmapSegmentationId, 2);
    await waitFor(() => surfaceProps(viewport).length === 1, 3000).catch(
      () => undefined
    );

    expect(propOf(2)?.uid).toBeUndefined();
    expect(surfaceProps(viewport).length).toBe(1);
    expect(surfaceProps(viewport)[0]).toBe(propOfSegment1);
    expect(propOf(1).actor).toBe(propOfSegment1);
    expect(segmentIndicesOfSurface()).toEqual([1]);
  }, 30000);

  it('takes the surface of the last segment off the viewport, with its geometry map entry and its cached geometry, when the last segment is erased', async function () {
    const series = await createSeries({
      id: 'surfacePlanarEraseAll',
      size: SIZE,
    });
    const viewport = createNextViewport(renderingEngine, 'surfaceEraseAll');

    await showVolume(viewport, series, 10);
    volumeLoader.createAndCacheDerivedLabelmapVolume(series.volumeId, {
      volumeId: labelmapSegmentationId,
    });

    const { voxelManager } = cache.getVolume(labelmapSegmentationId);

    fillSegmentBlock(voxelManager, 1, 1);
    fillSegmentBlock(voxelManager, 2, 2);
    segmentation.addSegmentations([
      {
        segmentationId: labelmapSegmentationId,
        representation: {
          type: Labelmap,
          data: { volumeId: labelmapSegmentationId },
        },
        segments: { 1: {}, 2: {} },
      },
    ]);
    csTools3d.segmentation
      .get(labelmapSegmentationId)
      .display.forViewport(viewport)
      .setRepresentation(Surface);
    await waitFor(() => surfaceProps(viewport).length === 2, 5000);

    const geometryMap = () =>
      segmentation.state.getSegmentation(labelmapSegmentationId)
        .representationData.Surface.geometryIds;
    const geometryIds = [...geometryMap().values()];

    expect(geometryIds.length).toBe(2);
    geometryIds.forEach((geometryId) => {
      expect(cache.getGeometry(geometryId)).toBeDefined();
    });

    segmentation.removeSegment(labelmapSegmentationId, 2);
    await waitFor(() => surfaceProps(viewport).length === 1, 3000);
    segmentation.removeSegment(labelmapSegmentationId, 1);
    await waitFor(() => surfaceProps(viewport).length === 0, 3000).catch(
      () => undefined
    );

    expect(surfaceProps(viewport).length).toBe(0);
    expect(
      getSurfaceActorEntry(viewport.id, labelmapSegmentationId, 1)?.uid
    ).toBeUndefined();
    expect([...geometryMap().keys()]).toEqual([]);
    geometryIds.forEach((geometryId) => {
      expect(cache.getGeometry(geometryId)).toBeUndefined();
    });
  }, 30000);

  it('caches no empty surface and keeps no entry of the last segment when the last segment is erased while an update of the surfaces computes', async function () {
    const rejections = [];
    const recordRejection = (event) => {
      rejections.push(String(event.reason?.message ?? event.reason));
    };

    window.addEventListener('unhandledrejection', recordRejection);

    try {
      const series = await createSeries({
        id: 'surfacePlanarEraseDuringUpdate',
        size: SIZE,
      });
      const viewport = createNextViewport(
        renderingEngine,
        'surfaceEraseDuringUpdate'
      );

      await showVolume(viewport, series, 10);
      volumeLoader.createAndCacheDerivedLabelmapVolume(series.volumeId, {
        volumeId: labelmapSegmentationId,
      });

      const { voxelManager } = cache.getVolume(labelmapSegmentationId);

      fillSegmentBlock(voxelManager, 1, 1);
      fillSegmentBlock(voxelManager, 2, 2);
      segmentation.addSegmentations([
        {
          segmentationId: labelmapSegmentationId,
          representation: {
            type: Labelmap,
            data: { volumeId: labelmapSegmentationId },
          },
          segments: { 1: {}, 2: {} },
        },
      ]);
      csTools3d.segmentation
        .get(labelmapSegmentationId)
        .display.forViewport(viewport)
        .setRepresentation(Surface);
      await waitFor(() => surfaceProps(viewport).length === 2, 5000);

      const geometryMap = () =>
        segmentation.state.getSegmentation(labelmapSegmentationId)
          .representationData.Surface.geometryIds;
      const geometryIds = [...geometryMap().values()];

      segmentation.removeSegment(labelmapSegmentationId, 2);
      await waitFor(() => surfaceProps(viewport).length === 1, 3000);
      await polySeg.updateSurfaceData(labelmapSegmentationId);

      expect([...geometryMap().keys()]).toEqual([1]);

      const update = polySeg.updateSurfaceData(labelmapSegmentationId);

      segmentation.removeSegment(labelmapSegmentationId, 1);
      await update;
      await twoFrames();

      expect(rejections).toEqual([]);
      expect([...geometryMap().keys()]).toEqual([]);
      geometryIds.forEach((geometryId) => {
        expect(cache.getGeometry(geometryId)).toBeUndefined();
      });

      await waitFor(() => surfaceProps(viewport).length === 0, 3000).catch(
        () => undefined
      );

      expect(surfaceProps(viewport).length).toBe(0);
      expect(
        getSurfaceActorEntry(viewport.id, labelmapSegmentationId, 1)?.uid
      ).toBeUndefined();
      expect([...geometryMap().keys()]).toEqual([]);
      expect(rejections).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', recordRejection);
    }
  }, 30000);

  it('draws the surface of a segment with voxels and caches none for a listed segment without voxels at the first conversion, and draws that segment once it has voxels', async function () {
    const rejections = [];
    const recordRejection = (event) => {
      rejections.push(String(event.reason?.message ?? event.reason));
    };

    window.addEventListener('unhandledrejection', recordRejection);

    try {
      const series = await createSeries({
        id: 'surfacePlanarEmptySegment',
        size: SIZE,
      });
      const viewport = createNextViewport(
        renderingEngine,
        'surfaceEmptySegment'
      );

      await showVolume(viewport, series, 10);
      volumeLoader.createAndCacheDerivedLabelmapVolume(series.volumeId, {
        volumeId: labelmapSegmentationId,
      });

      const { voxelManager } = cache.getVolume(labelmapSegmentationId);
      const allocated = spyOn(cache, 'putGeometrySync').and.callThrough();

      fillSegmentBlock(voxelManager, 1, 1);
      segmentation.addSegmentations([
        {
          segmentationId: labelmapSegmentationId,
          representation: {
            type: Labelmap,
            data: { volumeId: labelmapSegmentationId },
          },
          segments: { 1: {}, 2: {} },
        },
      ]);
      csTools3d.segmentation
        .get(labelmapSegmentationId)
        .display.forViewport(viewport)
        .setRepresentation(Surface);
      await waitFor(() => surfaceProps(viewport).length === 1, 5000).catch(
        () => undefined
      );
      await twoFrames();

      const geometryMap = () =>
        segmentation.state.getSegmentation(labelmapSegmentationId)
          .representationData.Surface?.geometryIds;

      expect(rejections).toEqual([]);
      expect(surfaceProps(viewport).length).toBe(1);
      expect([...(geometryMap()?.keys() ?? [])]).toEqual([1]);
      expect(
        allocated.calls
          .allArgs()
          .map(([, geometry]) => geometry.data.segmentIndex)
      ).toEqual([1]);
      expect(
        getSurfaceActorEntry(viewport.id, labelmapSegmentationId, 2)?.uid
      ).toBeUndefined();

      fillSegmentBlock(voxelManager, 2, 2);
      await polySeg.updateSurfaceData(labelmapSegmentationId);
      await waitFor(() => surfaceProps(viewport).length === 2, 3000).catch(
        () => undefined
      );

      expect(surfaceProps(viewport).length).toBe(2);
      expect([...geometryMap().keys()].sort()).toEqual([1, 2]);
      expect(cache.getGeometry(geometryMap().get(2)).data.segmentIndex).toBe(2);
      expect(rejections).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', recordRejection);
    }
  }, 30000);
});
