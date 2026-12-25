import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '../src/index';
import {
  atRest,
  createHeldSeries,
  createPlanarViewport,
  recordEvents,
  resizeTo,
  rounded,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { cache, Enums } = cornerstone3D;
const { ViewportStatus } = Enums;
const { ACQUISITION, AXIAL, SAGITTAL } = Enums.OrientationAxis;

/**
 * The view of a planar viewport, its state and its events, for acquired images
 * and for a reconstruction, and what the viewport shows while the image of a
 * scroll loads or fails, with the real render paths on the CPU. The
 * requirements are PLANAR-U-1 to 3, 11 to 16 and 28 of the planar viewport
 * requirements.
 */

let ct;
let viewport;

const canvasOf = (world, shown = viewport) =>
  rounded(shown.worldToCanvas(world));
const worldOf = (canvas, shown = viewport) =>
  rounded(shown.canvasToWorld(canvas));

beforeEach(() => {
  setUpHeldSeries();
  ct = createHeldSeries('ct');
  viewport = createPlanarViewport();
});

afterEach(tearDownHeldSeries);

describe.each([
  ['acquired images', ACQUISITION],
  ['a reconstruction', AXIAL],
])('The view of a planar viewport that shows %s', (_, orientation) => {
  /** A point of the slice on display, right of and above its centre. */
  let point;

  beforeEach(async () => {
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation },
    });
    await viewport.setImageIdIndex(4);
    await settle();
    point = viewport.canvasToWorld([48, 16]);
  });

  it('opens on the fit: all of the slice in the centre, 2 pixels for each mm', () => {
    expect(viewport.getZoom()).toBeCloseTo(1);
    expect(rounded(viewport.getPan())).toEqual([0, 0]);
    expect(viewport.getRotation()).toBe(0);
    // The edges of an image of 32 mm on a pane of 64 pixels.
    expect(worldOf([0, 0]).slice(0, 2)).toEqual([-0.5, -0.5]);
    expect(worldOf([64, 64]).slice(0, 2)).toEqual([31.5, 31.5]);
    expect(canvasOf(point)).toEqual([48, 16]);
  });

  it('zooms about its centre, or about the point that is given', () => {
    viewport.setZoom(2);
    expect(canvasOf(point)).toEqual([64, 0]);
    expect(viewport.getZoom()).toBeCloseTo(2);

    viewport.setZoom(1);
    viewport.setZoom(4, [48, 16]);
    expect(canvasOf(point)).toEqual([48, 16]);
    expect(viewport.getZoom()).toBeCloseTo(4);

    viewport.setScaleAtCanvasPoint([2, 2], [48, 16]);
    expect(canvasOf(point)).toEqual([48, 16]);
    expect(viewport.getScale().map((scale) => rounded([scale])[0])).toEqual([
      2, 2,
    ]);
  });

  it('moves the picture by the pixels of a pan at each zoom', () => {
    viewport.setZoom(4, [48, 16]);

    const [panX, panY] = viewport.getPan();

    viewport.setPan([panX + 7, panY - 3]);
    expect(canvasOf(point)).toEqual([55, 13]);
    expect(viewport.getZoom()).toBeCloseTo(4);
    viewport.setPan(viewport.getPan());
    expect(canvasOf(point)).toEqual([55, 13]);
  });

  it('rotates the picture clockwise about its centre', () => {
    viewport.setViewState({ rotation: 90 });

    expect(viewport.getRotation()).toBe(90);
    expect(canvasOf(point)).toEqual([48, 48]);
    viewport.setViewState({ rotation: 180 });
    expect(canvasOf(point)).toEqual([16, 48]);
  });

  it('mirrors the picture as it shows on the screen at a flip, also when it is rotated', () => {
    viewport.setViewState({ rotation: 30 });

    const [x, y] = canvasOf(point);

    viewport.setViewState({ flipHorizontal: true });
    expect(canvasOf(point)).toEqual(rounded([64 - x, y]));
    expect(viewport.getRotation()).toBe(330);
    viewport.setViewState({ flipVertical: true });
    expect(canvasOf(point)).toEqual(rounded([64 - x, 64 - y]));
    viewport.setViewState({ flipHorizontal: false, flipVertical: false });
    expect(canvasOf(point)).toEqual([x, y]);
  });

  it('stretches one axis, and gives the ratio and the zoom of the other one', () => {
    viewport.setScale([4, 2]);

    expect(rounded(viewport.getScale())).toEqual([4, 2]);
    expect(rounded(viewport.getAspectRatio())).toEqual([2, 1]);
    expect(viewport.getZoom()).toBeCloseTo(2);
    expect(canvasOf(point)).toEqual([96, 0]);
  });

  it('keeps the zoom, the pan, the rotation and the flips while the clinician scrolls', async () => {
    viewport.setViewState({ rotation: 90, flipHorizontal: true });
    viewport.setZoom(3);
    viewport.setPan([6, -4]);

    const framing = viewport.getViewFraming();
    const place = canvasOf(point);

    await viewport.scroll(2);
    await settle();

    expect(viewport.getSliceIndex()).toBe(6);
    expect(viewport.getViewFraming()).toEqual(framing);
    expect(canvasOf(point)).toEqual(place);
  });

  it('comes back from its state, also through JSON, on this viewport and on another one', async () => {
    viewport.setViewState({ rotation: 30, flipVertical: true });
    viewport.setZoom(2, [10, 20]);
    viewport.setPan([9, 5]);

    const state = JSON.parse(JSON.stringify(viewport.getViewState()));
    const other = createPlanarViewport('other');

    await other.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation },
    });
    other.setViewState(state);
    await settle();
    expect(other.getViewState()).toEqual(viewport.getViewState());
    expect(canvasOf(point, other)).toEqual(canvasOf(point));
    expect(other.getCurrentImageId()).toBe(viewport.getCurrentImageId());

    const events = recordEvents(viewport, ['camera']);

    viewport.setViewState(state);
    expect(viewport.getViewState()).toEqual(other.getViewState());
    expect(events.order).toEqual([]);

    // A framing says the same view with other anchors.
    viewport.setViewFraming(viewport.getViewFraming());
    expect(canvasOf(point)).toEqual(canvasOf(point, other));
  });

  it('gives a copy of its state, which a change does not reach', () => {
    const state = viewport.getViewState();
    const before = JSON.parse(JSON.stringify(state));

    state.scale[0] = 9;
    state.anchorCanvas[0] = 0;
    state.rotation = 90;
    expect(viewport.getViewState()).toEqual(before);
  });

  it.each([
    ['a zoom', (shown) => shown.setZoom(2)],
    ['a pan', (shown) => shown.setPan([5, 5])],
    ['a rotation', (shown) => shown.setViewState({ rotation: 45 })],
    ['a flip', (shown) => shown.setViewState({ flipVertical: true })],
    ['an anchor', (shown) => shown.setAnchorWorld([10, 10, 12])],
  ])('draws once and then tells the camera once for %s', (_name, change) => {
    const before = viewport.getResolvedView().toICamera();
    const events = recordEvents(viewport);

    change(viewport);

    expect(events.order).toEqual(['drawn', 'camera view']);

    const { previousCamera, camera } = events.details[1];

    expect(rounded(previousCamera.focalPoint)).toEqual(
      rounded(before.focalPoint)
    );
    expect(rounded(camera.focalPoint)).toEqual(
      rounded(viewport.getResolvedView().toICamera().focalPoint)
    );
  });

  it('goes back to the fit at a reset, with the slice and the look as they were', () => {
    const imageId = viewport.getCurrentImageId();

    viewport.setDisplaySetAppearance({ opacity: 0.4 });
    viewport.setViewState({ rotation: 30, flipHorizontal: true });
    viewport.setZoom(3);
    viewport.setPan([9, 9]);

    const events = recordEvents(viewport, ['camera', 'reset', 'look']);

    viewport.resetViewState();

    expect(canvasOf(point)).toEqual([48, 16]);
    expect(viewport.getViewState()).toMatchObject({
      rotation: 0,
      flipHorizontal: false,
      flipVertical: false,
    });
    expect(viewport.getCurrentImageId()).toBe(imageId);
    expect(viewport.getDisplaySetAppearance()).toEqual({ opacity: 0.4 });
    expect(events.order).toEqual(['camera view', 'reset']);
  });

  it('keeps the point in its centre and the height of the patient when the pane gets another size', () => {
    viewport.setZoom(2);
    viewport.setPan([10, 6]);

    const centre = worldOf([32, 32]);
    const heightOf = (height) => worldOf([0, height])[1] - worldOf([0, 0])[1];
    const height = heightOf(64);
    const events = recordEvents(viewport, ['camera']);

    resizeTo(viewport, 200, 100);

    expect(worldOf([100, 50])).toEqual(centre);
    expect(heightOf(100)).toBeCloseTo(height, 2);
    // Pixels keep their shape.
    expect(worldOf([200, 0])[0] - worldOf([100, 0])[0]).toBeCloseTo(height, 2);
    expect(events.order).toEqual(['camera resize']);
  });

  it('fits a display area to the new size of the pane, and counts it in no pan and no zoom', () => {
    const displayArea = {
      imageArea: [0.5, 0.5],
      imageCanvasPoint: { imagePoint: [0, 0], canvasPoint: [0, 0] },
    };

    viewport.setViewState({ displayArea });
    // Half of 32 mm fills 64 pixels, from the first corner.
    expect(worldOf([0, 0]).slice(0, 2)).toEqual([-0.5, -0.5]);
    expect(worldOf([64, 64]).slice(0, 2)).toEqual([15.5, 15.5]);
    resizeTo(viewport, 128, 128);
    expect(worldOf([128, 128]).slice(0, 2)).toEqual([15.5, 15.5]);
    expect(viewport.getViewState().displayArea).toEqual(
      expect.objectContaining(displayArea)
    );

    // A pan starts from the picture that the display area gave.
    const [panX, panY] = viewport.getPan();

    viewport.setPan([panX + 8, panY]);
    expect(viewport.getViewState().displayArea).toBeUndefined();
    expect(worldOf([8, 0]).slice(0, 2)).toEqual([-0.5, -0.5]);
  });

  it('keeps its view while the pane is hidden, and shows a framing that came meanwhile', () => {
    viewport.setZoom(2);
    viewport.setPan([10, 6]);

    const place = canvasOf(point);
    const framing = viewport.getViewFraming();

    resizeTo(viewport, 0, 0);
    expect(viewport.getViewFraming()).toEqual(framing);
    resizeTo(viewport, 64, 64);
    expect(canvasOf(point)).toEqual(place);

    resizeTo(viewport, 0, 0);
    viewport.setViewFraming({ zoom: 3, pan: [4, -2] });

    const { worldPan } = viewport.getViewFraming();

    // The same point of the patient is in the centre at the new size.
    resizeTo(viewport, 200, 100);
    expect(viewport.getZoom()).toBeCloseTo(3);
    expect(rounded(worldPan)).toEqual([2, -1]);
    expect(rounded(viewport.getViewFraming().worldPan)).toEqual([2, -1]);
  });
});

describe('The plane of a planar viewport', () => {
  it('comes back at a reset to the one of the viewport options, and never makes a volume of acquired images', async () => {
    const mpr = createPlanarViewport('mpr', {
      defaultOptions: { orientation: SAGITTAL },
    });

    await mpr.setDisplaySets({ displaySetId: 'ct' });
    mpr.setOrientation(AXIAL);
    mpr.resetViewState({ resetOrientation: false });
    expect(mpr.getViewState().orientation).toBe(AXIAL);
    mpr.resetViewState();
    expect(mpr.getViewState().orientation).toBe(SAGITTAL);

    const stack = createPlanarViewport('stack', {
      defaultOptions: { orientation: SAGITTAL },
    });

    await stack.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: ACQUISITION },
    });
    stack.resetViewState();
    await settle();
    expect(stack.getViewState().orientation).toBe(ACQUISITION);
    expect(stack.getImageIds()).toEqual(ct.imageIds);
    expect(stack.isInAcquisitionPlane()).toBe(true);
  });

  it('is stored with its slice in a reference, which brings this and another viewport back', async () => {
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL },
    });
    await viewport.setImageIdIndex(9);

    const reference = JSON.parse(JSON.stringify(viewport.getViewReference()));
    const id = viewport.getViewReferenceId();
    const { focalPoint } = viewport.getResolvedView().toICamera();

    viewport.setOrientation(AXIAL);
    expect(viewport.getViewReferenceId()).not.toBe(id);
    expect(viewport.isReferenceViewable(reference)).toBe(false);
    viewport.setViewReference(reference);
    expect(viewport.getViewReferenceId()).toBe(id);
    expect(viewport.getSliceIndex()).toBe(9);
    expect(viewport.isReferenceViewable(reference)).toBe(true);
    expect(viewport.isPlaneViewable(reference.planeRestriction)).toBe(true);

    const other = createPlanarViewport('other');

    await other.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL },
    });
    other.setViewReference(reference);
    expect(rounded(other.getResolvedView().toICamera().focalPoint)).toEqual(
      rounded(focalPoint)
    );
  });
});

describe('A planar viewport that shows nothing', () => {
  it('converts points both ways, and takes a zoom, a pan and a rotation', () => {
    viewport.setZoom(2, [10, 20]);
    viewport.setPan([3, 4]);
    viewport.setViewState({ rotation: 90 });

    const world = viewport.canvasToWorld([40, 25]);

    expect(canvasOf(world)).toEqual([40, 25]);
    expect(viewport.getZoom()).toBeCloseTo(2);
    expect(rounded(viewport.getPan())).toEqual([3, 4]);
    expect(viewport.getRotation()).toBe(90);
    expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);
  });

  it('refuses a slice, and takes and gives an anchor', async () => {
    await expect(viewport.setImageIdIndex(1)).rejects.toThrow('empty stack');
    expect(viewport.getAnchorWorld()).toBeUndefined();
    viewport.setAnchorWorld([1, 2, 3]);
    expect(viewport.getAnchorWorld()).toEqual([1, 2, 3]);
    viewport.setAnchorWorld();
    expect(viewport.getAnchorWorld()).toBeUndefined();
  });
});

describe('The images of a planar viewport while they load', () => {
  let events;

  beforeEach(async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    events = recordEvents(viewport);
  });

  it('show the image before until the next one is there, and draw it with a pan, a zoom and a window', async () => {
    ct.hold(1);

    const scrolled = viewport.scroll(1);

    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[0]);
    expect(viewport.getViewReference().referencedImageId).toBe(ct.imageIds[0]);
    expect(viewport.getCurrentImageIdIndex()).toBe(1);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
    // The scroll itself changes nothing on the picture.
    expect(events.order).toEqual(['camera imageRequest']);

    events.clear();
    viewport.setPan([5, 5]);
    viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 100 } });
    expect(events.order).toEqual([
      'drawn',
      'camera view',
      'drawn',
      'look edit',
    ]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);

    await atRest();
    events.clear();
    ct.release(1);
    expect(await scrolled).toBe(ct.imageIds[1]);
    // The view that shows the new image draws once more when it is at rest.
    expect(events.order.filter((name) => name === 'drawn')).toHaveLength(1);
    await settle();
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[1]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    expect(
      events.order.filter((name) => name === 'image navigation')
    ).toHaveLength(1);
    expect(rounded(viewport.getPan())).toEqual([5, 5]);
  });

  it('end on the image that was asked for last, and show none of those between', async () => {
    ct.hold(1, 2, 3);
    viewport.scroll(1);
    viewport.scroll(1);

    const last = viewport.scroll(1);

    ct.release(3);
    await last;
    ct.release(2, 1);
    await settle();

    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[3]);
    expect(
      events.details.filter(({ sliceIndex }) => sliceIndex !== undefined).length
    ).toBeGreaterThan(0);
    expect(
      events.details.map(({ imageId }) => imageId).filter(Boolean)
    ).toEqual([ct.imageIds[3]]);
  });

  it('keep the image before when one cannot be loaded, and load it when it is asked for again', async () => {
    ct.fail(1);
    await viewport.setImageIdIndex(1);
    await settle();

    expect(viewport.viewportStatus).toBe(ViewportStatus.LOAD_FAILED);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[0]);
    expect(viewport.getCurrentImageIdIndex()).toBe(1);

    await viewport.setImageIdIndex(2);
    await settle();
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[2]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);

    await viewport.setImageIdIndex(1);
    await settle();
    ct.repair(1);
    await viewport.setImageIdIndex(1);
    await settle();
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[1]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('stay between the first and the last one', async () => {
    expect(await viewport.setImageIdIndex(99)).toBe(ct.imageIds[7]);
    expect(viewport.getCurrentImageIdIndex()).toBe(7);
    expect(await viewport.setImageIdIndex(-5)).toBe(ct.imageIds[0]);
    await viewport.scroll(-1);
    expect(viewport.getCurrentImageIdIndex()).toBe(0);
    await viewport.scroll(-1, { loop: true });
    expect(viewport.getCurrentImageIdIndex()).toBe(7);
  });

  it('show no other image before the one of the place that a mount starts at', async () => {
    const other = createPlanarViewport('other');
    const shown = [];
    const opened = recordEvents(other, ['image', 'drawn']);

    other.element.addEventListener(Enums.Events.IMAGE_RENDERED, () =>
      shown.push(other.getCurrentImageId())
    );
    ct.hold(5);

    const mount = other.setDisplaySets({
      displaySetId: 'ct',
      options: {
        initialViewReference: {
          FrameOfReferenceUID: 'held-series-frame',
          cameraFocalPoint: [16, 16, 15],
          viewPlaneNormal: [0, 0, -1],
        },
      },
    });

    await settle();
    expect(shown).toEqual([]);
    ct.release(5);
    await mount;
    await settle();

    expect(other.getCurrentImageId()).toBe(ct.imageIds[5]);
    expect(new Set(shown)).toEqual(new Set([ct.imageIds[5]]));
    expect(
      opened.details.map(({ imageId }) => imageId).filter(Boolean)
    ).toEqual([ct.imageIds[5]]);
  });

  it('start with the best stage of the first image that came while the mount loaded', async () => {
    const mr = createHeldSeries('mr');
    const other = createPlanarViewport('other');

    mr.hold(0);

    const mount = other.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'mr', options: { orientation: SAGITTAL } }
    );
    const getImage = cache.getImage.bind(cache);
    const better = {
      ...getImage(ct.imageIds[0]),
      imageQualityStatus: Enums.ImageQualityStatus.FULL_RESOLUTION,
      minPixelValue: -7,
    };

    getImage(ct.imageIds[0]).imageQualityStatus =
      Enums.ImageQualityStatus.LOSSY;

    const spy = jest
      .spyOn(cache, 'getImage')
      .mockImplementation((imageId, ...rest) =>
        imageId === ct.imageIds[0] ? better : getImage(imageId, ...rest)
      );

    mr.release(0);
    await mount;
    expect(other.getScalarRange()[0]).toBe(-7);
    spy.mockRestore();
  });
});

describe('The calibration of a planar viewport', () => {
  it('draws, and tells the image and its scale to the tools', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const details = [];
    const events = recordEvents(viewport, ['drawn', 'camera']);

    viewport.element.addEventListener(
      Enums.Events.IMAGE_SPACING_CALIBRATED,
      ({ detail }) => details.push(detail)
    );
    viewport.calibrateSpacing(ct.imageIds[0]);

    expect(events.order).toEqual(['drawn']);
    expect(details).toHaveLength(1);
    expect(details[0]).toMatchObject({
      viewportId: 'planar',
      imageId: ct.imageIds[0],
    });
    expect(details[0].worldToIndex).toHaveLength(16);
  });
});
