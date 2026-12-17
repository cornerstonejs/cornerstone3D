import * as cornerstone3D from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  STRAIGHT_PLANE,
  createNextViewport,
  createSeries,
  dot,
  drawPathOf,
  expectPointsClose,
  renderAndWait,
  showStack,
  sliceNormal,
  waitFor,
  worldOfVoxel,
} from './utils/planarSeriesBothModes';

const { Enums, utilities, displaySetRegistry } = cornerstone3D;
const { OrientationAxis, Events, BlendModes } = Enums;

const renderingEngineId = utilities.uuidv4();

/**
 * What a test reads of a pane before and after its move from its images to
 * the volume: how its source reads one plane (`reslice` of the render plan)
 * and its code path (`drawPathOf`), the image and the world point of the
 * slice, the zoom and the pan, the window on display and the display sets.
 */
function readPane(viewport) {
  const camera = viewport.getResolvedView().toICamera();
  const sourceDisplaySetId = viewport.getSourceDisplaySetId();

  return {
    plan: viewport.getRenderPlan().map(({ reslice }) => reslice),
    path: drawPathOf(viewport),
    mode: viewport.getCurrentMode(),
    imageId: viewport.getCurrentImageId(),
    focalPoint: camera.focalPoint,
    viewPlaneNormal: camera.viewPlaneNormal,
    zoom: viewport.getZoom(),
    pan: viewport.getPan(),
    voiRange:
      viewport.getEffectiveDisplaySetAppearance(sourceDisplaySetId).voiRange,
    displaySetIds: viewport
      .getDisplaySets()
      .map(({ displaySetId }) => displaySetId),
    centreWorld: viewport.canvasToWorld([200, 150]),
  };
}

/**
 * Counts the events of a pane from now on, and reads the grey of the pixel
 * at the centre of the canvas at each draw, so a draw of an empty pane shows
 * as a 0.
 */
function watchPane(viewport) {
  const seen = { renderPlanChanged: [], pipelineChanged: 0, drawnGreys: [] };
  const onPlan = (evt) => seen.renderPlanChanged.push(evt.detail);
  const onPipeline = (evt) => {
    if (evt.detail.viewportId === viewport.id) {
      seen.pipelineChanged += 1;
    }
  };
  const onRendered = () => {
    const canvas = viewport.getCanvas();
    const [grey] = canvas
      .getContext('2d')
      .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;

    seen.drawnGreys.push(grey);
  };

  viewport.element.addEventListener(Events.RENDER_PLAN_CHANGED, onPlan);
  viewport.element.addEventListener(Events.IMAGE_RENDERED, onRendered);
  cornerstone3D.eventTarget.addEventListener(
    Events.RENDERING_PIPELINE_CHANGED,
    onPipeline
  );

  return seen;
}

/** The pixels of the canvas of a pane, as RGBA bytes. */
function readCanvas(viewport) {
  const canvas = viewport.getCanvas();

  return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    .data;
}

/**
 * Compares two pictures of one canvas: the largest difference of a grey
 * value, the number of pixels that differ by more than `tolerance` grey
 * levels, and the number of pixels that are not black in the first one.
 */
function comparePictures(first, second, tolerance) {
  const result = { largest: 0, differing: 0, drawn: 0, pixels: 0 };

  for (let offset = 0; offset < first.length; offset += 4) {
    const difference = Math.abs(first[offset] - second[offset]);

    result.pixels += 1;
    result.largest = Math.max(result.largest, difference);
    result.differing += difference > tolerance ? 1 : 0;
    result.drawn += first[offset] > 0 ? 1 : 0;
  }

  return result;
}

/** Resolves when the source of a pane is drawn from its volume. */
function waitForVolume(viewport) {
  return waitFor(() => viewport.getCurrentMode() === 'volume');
}

/** The plane of the images of a test series, off the patient origin. */
const IMAGES_NORMAL = sliceNormal({ plane: STRAIGHT_PLANE });

describe('A planar viewport that draws images moves to the volume of those images in place -- ', () => {
  let renderingEngine;

  beforeEach(function () {
    const testEnv = testUtils.setupTestEnvironment({
      renderBackend: 'auto',
      renderingEngineId,
      toolGroupIds: ['default'],
    });

    renderingEngine = testEnv.renderingEngine;
  });

  afterEach(function () {
    cornerstone3D.setRenderBackend('auto');
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
  });

  /** A pane on its images at image 5, zoomed and panned, with a set window. */
  async function showZoomedStack(id) {
    const series = await createSeries({ id });
    const viewport = createNextViewport(renderingEngine, `${id}Viewport`);

    await showStack(viewport, series, 5);
    viewport.setZoom(1.6);
    viewport.setPan([14, -9]);
    await renderAndWait(viewport);

    return { series, viewport };
  }

  it('by ensureVolume(): the path goes from frame to cpu, the image, the world point of the slice, the zoom and the pan stay, and the window becomes the default window of the volume with no override, with no RENDER_PLAN_CHANGED (the plane is read as it was, with no copy) and no draw of an empty pane', async function () {
    const { series, viewport } = await showZoomedStack('moveEnsure');
    const before = readPane(viewport);
    const seen = watchPane(viewport);

    expect(before.plan).toEqual(['none']);
    expect(before.path).toBe('frame-gpu');
    expect(before.mode).toBe('stack');
    expect(before.imageId).toBe(series.imageIds[5]);

    const moved = await viewport.ensureVolume();

    await renderAndWait(viewport);

    const after = readPane(viewport);

    expect(moved).toBe(true);
    expect(after.plan).toEqual(['none']);
    expect(after.path).toBe('cpu-gpu');
    expect(after.mode).toBe('volume');
    expect(after.imageId).toBe(before.imageId);
    expect(dot(after.focalPoint, IMAGES_NORMAL)).toBeCloseTo(
      dot(worldOfVoxel(series, [0, 0, 5]), IMAGES_NORMAL),
      4
    );
    expectPointsClose(after.viewPlaneNormal, before.viewPlaneNormal);
    expect(after.zoom).toBeCloseTo(before.zoom, 4);
    expectPointsClose(after.pan, before.pan, 2);
    expectPointsClose(after.centreWorld, before.centreWorld, 2);
    expect(after.voiRange).toEqual(viewport.getDefaultVOIRange());
    expect(viewport.getDisplaySetAppearance()).toEqual({});
    expect(after.displaySetIds).toEqual(before.displaySetIds);
    expect(seen.renderPlanChanged.length).toBe(0);
    expect(seen.pipelineChanged).toBe(1);
    expect(seen.drawnGreys.length).toBeGreaterThan(0);
    expect(seen.drawnGreys.every((grey) => grey > 0)).toBe(true);
    expect(await viewport.ensureVolume()).toBe(true);
    expect(seen.renderPlanChanged.length).toBe(0);
    expect(seen.pipelineChanged).toBe(1);
  });

  [
    ['setOrientation', (viewport) => viewport.setOrientation('sagittal')],
    [
      'setViewState',
      (viewport) =>
        viewport.setViewState({ orientation: OrientationAxis.SAGITTAL }),
    ],
  ].forEach(([name, turn]) => {
    it(`by ${name}: the view state holds the orientation when the call returns, the pane keeps its picture, and it draws the sagittal plane through the centre of the image on display when the volume is mounted`, async function () {
      const { series, viewport } = await showZoomedStack(`move${name}`);
      const before = readPane(viewport);
      const seen = watchPane(viewport);

      turn(viewport);

      expect(viewport.getViewState().orientation).toBe(
        OrientationAxis.SAGITTAL
      );
      expect(viewport.getCurrentMode()).toBe('stack');
      expectPointsClose(
        viewport.getResolvedView().toICamera().viewPlaneNormal,
        before.viewPlaneNormal
      );

      await waitForVolume(viewport);
      await renderAndWait(viewport);

      const after = readPane(viewport);
      const imageCentre = worldOfVoxel(series, [
        (series.size.columns - 1) / 2,
        (series.size.rows - 1) / 2,
        5,
      ]);

      expect(after.plan).toEqual(['gather']);
      expect(after.path).toBe('cpu-gpu');
      expect(viewport.getViewState().orientation).toBe(
        OrientationAxis.SAGITTAL
      );
      expectPointsClose(after.viewPlaneNormal.map(Math.abs), [1, 0, 0]);
      expect(after.focalPoint[0]).toBeCloseTo(imageCentre[0], 0);
      expect(after.zoom).toBeCloseTo(before.zoom, 4);
      expect(after.voiRange).toEqual(viewport.getDefaultVOIRange());
      expect(viewport.getDisplaySetAppearance()).toEqual({});
      expect(seen.renderPlanChanged.length).toBe(1);
      expect(seen.renderPlanChanged[0].previous.reslice).toBe('none');
      expect(seen.renderPlanChanged[0].current.reslice).toBe('gather');
      expect(seen.pipelineChanged).toBe(1);
      expect(seen.drawnGreys.every((grey) => grey > 0)).toBe(true);
    });
  });

  it('by a slab: a slabThickness above 0 on a pane that draws images moves it to the GPU volume path, with one RENDER_PLAN_CHANGED, and the image and the zoom stay', async function () {
    const { viewport } = await showZoomedStack('moveSlab');
    const before = readPane(viewport);
    const seen = watchPane(viewport);

    viewport.setDisplaySetAppearance({
      slabThickness: 20,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });

    await waitForVolume(viewport);
    await renderAndWait(viewport);

    const after = readPane(viewport);

    expect(after.plan).toEqual(['texture3d']);
    expect(after.path).toBe('gpuVolume-gpu');
    expect(after.imageId).toBe(before.imageId);
    expect(after.zoom).toBeCloseTo(before.zoom, 4);
    expectPointsClose(after.pan, before.pan, 2);
    expect(seen.renderPlanChanged.length).toBe(1);
    expect(seen.renderPlanChanged[0].previous.reslice).toBe('none');
    expect(seen.renderPlanChanged[0].current.reslice).toBe('texture3d');
    expect(seen.renderPlanChanged[0].current.slab).toBe(20);
    expect(seen.drawnGreys.every((grey) => grey > 0)).toBe(true);
  });

  it('keeps an overlay of the pane, which is on its own volume from its mount, and never goes back to the images before the next setDisplaySets', async function () {
    const { series, viewport } = await showZoomedStack('moveOverlay');
    const overlay = await createSeries({ id: 'moveOverlayPT' });
    const overlayId = 'moveOverlayPT:displaySet';

    displaySetRegistry.add(overlayId, { imageIds: overlay.imageIds });
    await viewport.addDisplaySet(overlayId, {
      role: 'overlay',
      initialImageIdIndex: 5,
    });
    await renderAndWait(viewport);

    expect(
      viewport
        .getRenderPlan()
        .map(({ displaySetId }) => drawPathOf(viewport, displaySetId))
    ).toEqual(['frame-gpu', 'cpu-gpu']);

    expect(await viewport.ensureVolume()).toBe(true);
    await renderAndWait(viewport);

    expect(
      viewport.getDisplaySets().map(({ displaySetId }) => displaySetId)
    ).toEqual([viewport.getSourceDisplaySetId(), overlayId]);
    expect(
      viewport
        .getRenderPlan()
        .map(({ displaySetId }) => drawPathOf(viewport, displaySetId))
    ).toEqual(['cpu-gpu', 'cpu-gpu']);
    expect(viewport.getRenderPlan().map(({ reslice }) => reslice)).toEqual([
      'none',
      'none',
    ]);

    viewport.setOrientation(OrientationAxis.ACQUISITION);
    viewport.setDisplaySetAppearance({ slabThickness: undefined });

    const backend = cornerstone3D.getRenderBackend();

    cornerstone3D.setRenderBackend('cpu');
    await waitFor(() => viewport.getRenderPlan()[0].draw === 'canvas');
    cornerstone3D.setRenderBackend(backend);
    await waitFor(() => viewport.getRenderPlan()[0].draw === 'webgl');

    expect(viewport.getCurrentMode()).toBe('volume');
    expect(viewport.getCurrentImageId()).toBe(series.imageIds[5]);
  });

  [
    ['at the fit of the mount', () => undefined],
    [
      'zoomed and panned',
      (viewport) => {
        viewport.setZoom(1.6);
        viewport.setPan([14, -9]);
      },
    ],
  ].forEach(([name, frame]) => {
    it(`draws the same pixels in the plane of the images before and after ensureVolume(), ${name}`, async function () {
      const series = await createSeries({ id: `moveParity${name.length}` });
      const viewport = createNextViewport(
        renderingEngine,
        `moveParity${name.length}Viewport`
      );

      await showStack(viewport, series, 3);
      frame(viewport);
      viewport.setDisplaySetAppearance({
        voiRange: { lower: 0, upper: 255 },
      });
      await renderAndWait(viewport);

      const asImages = readCanvas(viewport);

      expect(drawPathOf(viewport)).toBe('frame-gpu');
      expect(await viewport.ensureVolume()).toBe(true);
      await renderAndWait(viewport);

      const asVolume = readCanvas(viewport);
      const parity = comparePictures(asImages, asVolume, 2);

      expect(drawPathOf(viewport)).toBe('cpu-gpu');
      expect(parity.drawn).toBeGreaterThan(parity.pixels / 4);
      expect(parity.largest).toBeLessThanOrEqual(2);
      expect(parity.differing).toBe(0);
    });
  });

  it('changes nothing for a series that is no regular grid: ensureVolume() resolves false, a turn and a slab change nothing, canRenderOrientation answers false, and one warning is given', async function () {
    const series = await createSeries({ id: 'moveUneven' });
    const uneven = [0, 1, 2, 3, 7].map((index) => series.imageIds[index]);
    const viewport = createNextViewport(renderingEngine, 'moveUnevenViewport');
    const log = utilities.logger.coreLog.getLogger(
      'RenderingEngine',
      'PlanarViewport'
    );

    await showStack(viewport, { ...series, imageIds: uneven }, 2);

    const before = readPane(viewport);
    const seen = watchPane(viewport);

    spyOn(log, 'warn');

    expect(viewport.canRenderOrientation(OrientationAxis.SAGITTAL)).toBe(false);
    expect(viewport.canRenderOrientation(OrientationAxis.AXIAL)).toBe(true);
    expect(await viewport.ensureVolume()).toBe(false);
    viewport.setOrientation(OrientationAxis.SAGITTAL);
    viewport.setViewState({
      orientation: { viewPlaneNormal: [1, 0, 0], viewUp: [0, 0, 1] },
    });
    viewport.setDisplaySetAppearance({
      slabThickness: 6,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    expect(await viewport.ensureVolume()).toBe(false);
    await renderAndWait(viewport);

    const warnings = log.warn.calls
      .allArgs()
      .map((args) => args.join(' '))
      .filter((message) => message.includes('form no regular grid'));

    const after = readPane(viewport);

    expect(warnings.length).toBe(1);
    expect(after.plan).toEqual(['none']);
    expect(after.path).toBe('frame-gpu');
    expect(after.mode).toBe('stack');
    expect(after.imageId).toBe(before.imageId);
    expect(viewport.getViewState().orientation).toBe(
      OrientationAxis.ACQUISITION
    );
    expectPointsClose(after.viewPlaneNormal, before.viewPlaneNormal);
    expect(after.zoom).toBeCloseTo(before.zoom, 4);
    expect(seen.renderPlanChanged.length).toBe(0);
    expect(seen.pipelineChanged).toBe(0);
  });

  [
    ['no orientation', undefined, 0, 'frame', 'none'],
    ['ACQUISITION', OrientationAxis.ACQUISITION, 0, 'frame', 'none'],
    [
      'the plane of the images by name',
      OrientationAxis.AXIAL,
      0,
      'cpu',
      'none',
    ],
    ['another plane', OrientationAxis.SAGITTAL, 0, 'cpu', 'gather'],
    [
      'view vectors',
      { viewPlaneNormal: [0, 0, -1], viewUp: [0, -1, 0] },
      0,
      'cpu',
      'none',
    ],
    ['no orientation and a slab', undefined, 20, 'gpuVolume', 'texture3d'],
    ['no orientation and a thin slab', undefined, 6, 'cpu', 'gather'],
  ].forEach(([name, orientation, slabThickness, slice, reslice], index) => {
    it(`mounts a grid with ${name} as ${slice}`, async function () {
      const series = await createSeries({ id: `mountTable${index}` });
      const viewport = createNextViewport(
        renderingEngine,
        `mountTable${index}Viewport`
      );
      const displaySetId = `mountTable${index}:displaySet`;

      displaySetRegistry.add(displaySetId, { imageIds: series.imageIds });
      await viewport.setDisplaySets({
        displaySetId,
        options: {
          ...(orientation ? { orientation } : {}),
          ...(slabThickness
            ? {
                appearance: {
                  slabThickness,
                  blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
                },
              }
            : {}),
        },
      });
      await renderAndWait(viewport);

      expect(drawPathOf(viewport)).toBe(`${slice}-gpu`);
      expect(viewport.getRenderPlan()[0].reslice).toBe(reslice);
      expect(viewport.getRenderPlan()[0].slab).toBe(slabThickness);
      expect(viewport.getCurrentMode()).toBe(
        slice === 'frame' ? 'stack' : 'volume'
      );
      expect(viewport.getDisplaySets()[0].options.mode).toBeUndefined();
    });
  });

  it('is never moved by a reset: resetViewState() of a pane that draws images, in a viewport whose options name another plane, keeps the images', async function () {
    const series = await createSeries({ id: 'moveReset' });

    testUtils.createViewports(renderingEngine, {
      viewportId: 'moveResetViewport',
      viewportType: Enums.ViewportType.PLANAR,
      orientation: OrientationAxis.SAGITTAL,
      width: 400,
      height: 300,
      useEnableElement: true,
    });

    const viewport = renderingEngine.getViewport('moveResetViewport');

    await showStack(viewport, series, 3);
    viewport.setZoom(1.6);
    await renderAndWait(viewport);

    const seen = watchPane(viewport);
    const normal = viewport.getResolvedView().toICamera().viewPlaneNormal;

    viewport.resetViewState();
    await renderAndWait(viewport);
    await renderAndWait(viewport);

    expect(viewport.getCurrentMode()).toBe('stack');
    expect(drawPathOf(viewport)).toBe('frame-gpu');
    expect(viewport.getViewState().orientation).toBe(
      OrientationAxis.ACQUISITION
    );
    expect(viewport.getCurrentImageId()).toBe(series.imageIds[3]);
    expect(viewport.getZoom()).toBeCloseTo(1, 4);
    expectPointsClose(
      viewport.getResolvedView().toICamera().viewPlaneNormal,
      normal
    );
    expect(seen.renderPlanChanged.length).toBe(0);
    expect(seen.pipelineChanged).toBe(0);
  });

  it('shows the same image after the move for a series that is registered in the reverse order of its positions', async function () {
    const series = await createSeries({ id: 'moveReversed' });
    const viewport = createNextViewport(
      renderingEngine,
      'moveReversedViewport'
    );
    const reversed = [...series.imageIds].reverse();

    await showStack(viewport, { ...series, imageIds: reversed }, 1);

    const before = readPane(viewport);

    expect(before.imageId).toBe(reversed[1]);
    expect(viewport.getCurrentImageIdIndex()).toBe(1);
    expect(await viewport.ensureVolume()).toBe(true);
    await renderAndWait(viewport);

    const after = readPane(viewport);

    expect(after.imageId).toBe(reversed[1]);
    expect(viewport.getImageIds()).toEqual(series.imageIds);
    expect(viewport.getImageIds().indexOf(after.imageId)).toBe(6);
    expect(dot(after.focalPoint, IMAGES_NORMAL)).toBeCloseTo(
      dot(before.focalPoint, IMAGES_NORMAL),
      4
    );
  });

  it('requests one image at the mount of a long stack, and the rest only after the move', async function () {
    const series = await createSeries({
      id: 'moveLong',
      size: {
        rows: 16,
        columns: 16,
        slices: 40,
        columnSpacing: 1,
        rowSpacing: 1,
        sliceSpacing: 1,
      },
    });
    const viewport = createNextViewport(renderingEngine, 'moveLongViewport');
    const requested = new Set();

    cornerstone3D.cache.purgeCache();

    const displaySetId = 'moveLong:displaySet';
    const onLoaded = (evt) => requested.add(evt.detail.image.imageId);

    cornerstone3D.eventTarget.addEventListener(Events.IMAGE_LOADED, onLoaded);
    displaySetRegistry.add(displaySetId, { imageIds: series.imageIds });
    await viewport.setDisplaySets({
      displaySetId,
      options: { initialImageIdIndex: 7 },
    });
    await renderAndWait(viewport);

    expect([...requested]).toEqual([series.imageIds[7]]);
    expect(await viewport.ensureVolume()).toBe(true);
    await waitFor(() => requested.size === series.imageIds.length, 8000);
    cornerstone3D.eventTarget.removeEventListener(
      Events.IMAGE_LOADED,
      onLoaded
    );

    expect(requested.size).toBe(40);
    expect(viewport.getCurrentImageId()).toBe(series.imageIds[7]);
  });
});
