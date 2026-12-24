import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Enums } from '../src/index';
import {
  FIRST,
  PANE,
  SECOND,
  VIDEO,
  animationFrames,
  createVideoPane,
} from './utils/videoStandIn';

const { Events } = Enums;
const FIT = Math.min(PANE.width / VIDEO.width, PANE.height / VIDEO.height);
const CENTRE = [VIDEO.width / 2, VIDEO.height / 2, 0];

let pane;
let viewport;

const centreOfPane = () =>
  viewport.canvasToWorld([
    pane.element.clientWidth / 2,
    pane.element.clientHeight / 2,
  ]);
/** The CSS pixels of one pixel of the video on the screen. */
const magnification = () => {
  const [left] = viewport.worldToCanvas([0, 0, 0]);
  const [right] = viewport.worldToCanvas([1, 0, 0]);

  return right - left;
};
const expectPoint = (actual, expected) =>
  expected.forEach((value, axis) => expect(actual[axis]).toBeCloseTo(value, 6));

beforeEach(() => {
  pane = createVideoPane();
  ({ viewport } = pane);
});

afterEach(() => pane.close());

describe('A video that opens', () => {
  it('shows its first frame, paused, silent, at its own speed, whole and in the middle', async () => {
    const changes = pane.recordEvents(Events.DISPLAY_SETS_CHANGED);
    const images = pane.recordEvents(Events.NEW_IMAGE);

    await pane.setDisplaySets({ displaySetId: FIRST });

    const video = pane.videoOf();

    expect(viewport.getFrameNumber()).toBe(1);
    expect(viewport.isPlaying()).toBe(false);
    expect(video).toMatchObject({ muted: true, loop: true, playbackRate: 1 });
    expect(video.style.width).toBe(`${VIDEO.width * FIT}px`);
    expect(video.style.height).toBe(`${VIDEO.height * FIT}px`);
    expect([viewport.getZoom(), viewport.getPan()]).toEqual([1, [0, 0]]);
    expectPoint(centreOfPane(), CENTRE);
    expect(changes).toHaveLength(1);
    expect(
      images.map(({ cause, sliceIndex }) => ({ cause, sliceIndex }))
    ).toEqual([{ cause: 'mount', sliceIndex: 0 }]);
  });

  it('opens on the frame and with the look that the application asks for', async () => {
    await pane.setDisplaySets({
      displaySetId: FIRST,
      options: { frameNumber: 12, appearance: { muted: false, loop: false } },
    });

    expect(viewport.getFrameNumber()).toBe(12);
    expect(pane.videoOf()).toMatchObject({ muted: false, loop: false });
    expect(viewport.getDisplaySets()).toEqual([
      { displaySetId: FIRST, options: { role: 'source', frameNumber: 12 } },
    ]);

    await pane.setDisplaySets({ displaySetId: FIRST });
    expect(viewport.getFrameNumber()).toBe(1);
    expect(viewport.getDisplaySets()).toEqual([
      { displaySetId: FIRST, options: { role: 'source' } },
    ]);
  });

  it('takes the place of the video before, and nothing of its view or its look', async () => {
    await pane.setDisplaySets({
      displaySetId: FIRST,
      options: { frameNumber: 30 },
    });

    const before = pane.videoOf(FIRST);

    viewport.setZoom(3, [50, 60]);
    viewport.setPan([20, 10]);
    viewport.setViewState({
      rotation: 45,
      frameRange: [5, 9],
      scrollStep: { value: 2, unit: Enums.VideoEnums.SpeedUnit.FRAME },
    });
    viewport.setDisplaySetAppearance({
      invert: true,
      loop: false,
      playbackRate: 2,
    });
    await viewport.play();
    await pane.setDisplaySets({ displaySetId: SECOND });

    const video = pane.videoOf(SECOND);

    expect(before.isConnected).toBe(false);
    expect(before.paused).toBe(true);
    expect(before.hasAttribute('src')).toBe(false);
    expect(pane.element.querySelectorAll('video')).toHaveLength(1);
    expect(viewport.getFrameNumber()).toBe(1);
    expect(viewport.isPlaying()).toBe(false);
    expect([viewport.getZoom(), viewport.getPan()]).toEqual([1, [0, 0]]);
    expect(viewport.getViewState()).toEqual({
      currentTimeSeconds: 0,
      anchorCanvas: [0.5, 0.5],
      scale: 1,
      scaleMode: 'fit',
      rotation: 0,
      // How far a scroll goes belongs to the viewport.
      scrollStep: { value: 2, unit: Enums.VideoEnums.SpeedUnit.FRAME },
    });
    expect(video).toMatchObject({ loop: true, playbackRate: 1 });
    expect(video.style.filter).toBe('');
  });
});

describe('The fit of a video', () => {
  it.each([
    ['contain', [0, 50, 400, 200]],
    ['cover', [-100, 0, 600, 300]],
    ['fill', [0, 0, 400, 300]],
    ['none', [100, 100, 200, 100]],
    ['scale-down', [100, 100, 200, 100]],
  ])('%s shows it in the middle of the viewport', async (objectFit, box) => {
    await pane.setDisplaySets({
      displaySetId: FIRST,
      options: { appearance: { objectFit } },
    });

    const { left, top, width, height } = pane.videoOf().style;

    expect([left, top, width, height].map(parseFloat)).toEqual(box);
  });
});

describe('The view of a video', () => {
  it('stays from frame to frame', async () => {
    await pane.setDisplaySets({ displaySetId: FIRST });
    viewport.setZoom(3, [50, 60]);
    viewport.setPan([12, -8]);
    viewport.setViewState({ rotation: 45 });

    const { currentTimeSeconds, ...view } = viewport.getViewState();

    await viewport.setFrameNumber(30);

    const { currentTimeSeconds: later, ...viewLater } = viewport.getViewState();

    expect(later).toBeGreaterThan(currentTimeSeconds);
    expect(viewLater).toEqual(view);
  });
});

describe('A turn of a video', () => {
  const centre = [PANE.width / 2, PANE.height / 2];
  const corners = () =>
    [
      [0, 0, 0],
      [VIDEO.width, VIDEO.height, 0],
    ].flatMap((corner) => viewport.worldToCanvas(corner));
  const expectSame = (values, expected) =>
    values.forEach((value, index) =>
      expect(value).toBeCloseTo(expected[index], 6)
    );

  beforeEach(async () => {
    await pane.setDisplaySets({ displaySetId: FIRST });
    viewport.setZoom(3, [70, 40]);
  });

  it.each([
    ['its view state', (rotation) => viewport.setViewState({ rotation })],
    [
      'its view state, turned from the rotation that it has',
      (rotation) =>
        viewport.updateViewState((viewState) => ({
          rotation: viewState.rotation + (rotation - viewport.getRotation()),
        })),
    ],
    ['its framing', (rotation) => viewport.setViewFraming({ rotation })],
  ])(
    'is about the centre of the viewport, also after a zoom at a point, by %s',
    (_name, turn) => {
      const point = viewport.canvasToWorld(centre);
      const upright = corners();

      for (const rotation of [90, 30]) {
        turn(rotation);
        expect(viewport.getRotation()).toBe(rotation);
        expectSame(viewport.canvasToWorld(centre), point);
      }

      turn(0);
      expectSame(corners(), upright);
      expect(viewport.getZoom()).toBe(3);
    }
  );

  it('is about the centre together with a zoom', () => {
    const point = viewport.canvasToWorld(centre);

    viewport.setViewFraming({ rotation: 90, zoom: 2 });
    expectSame(viewport.canvasToWorld(centre), point);
    viewport.setZoom(3, [70, 40]);

    const next = viewport.canvasToWorld(centre);

    viewport.setViewState({ rotation: 180, scale: 1.5 });
    expectSame(viewport.canvasToWorld(centre), next);
  });

  it.each([
    ['as it is', (viewState) => viewState],
    ['through JSON', (viewState) => JSON.parse(JSON.stringify(viewState))],
  ])(
    'is no part of a view state that names its anchor, which is set %s',
    (_name, copy) => {
      const zoomed = viewport.getViewState();

      // About another point than the centre, which the state names itself.
      viewport.setViewState(copy({ ...zoomed, rotation: 45 }));

      const stored = viewport.getViewState();
      const place = corners();

      expect(stored).toEqual({ ...zoomed, rotation: 45 });

      // The view on display has the same anchor, and then another one.
      viewport.setViewState(copy(zoomed));
      expect(viewport.getViewState()).toEqual(zoomed);
      viewport.setViewState(copy(stored));
      expectSame(corners(), place);
      viewport.setViewState({ rotation: 200 });
      viewport.setViewState(copy(stored));
      expect(viewport.getViewState()).toEqual(stored);
      expectSame(corners(), place);
    }
  );

  it.each([
    ['as it is', (viewState) => viewState],
    ['through JSON', (viewState) => JSON.parse(JSON.stringify(viewState))],
  ])('leaves a stored fit, which comes back %s after a pan', (_name, copy) => {
    viewport.resetViewState();

    const stored = viewport.getViewState();
    const place = corners();

    viewport.setPan([50, 30]);
    viewport.setViewState(copy(stored));
    expectSame(corners(), place);
    expect(viewport.getPan()).toEqual([0, 0]);

    viewport.setZoom(3, [70, 40]);
    viewport.setViewState({ rotation: 60 });
    viewport.setViewState(copy(stored));
    expectSame(corners(), place);
  });

  it('changes nothing of a stored view, which comes back as it was', () => {
    viewport.setViewState({ rotation: 30 });
    viewport.setZoom(4, [310, 220]);

    const stored = viewport.getViewState();
    const place = corners();

    viewport.setViewState({ rotation: 200 });
    viewport.setZoom(1);
    viewport.setViewState(stored);
    expectSame(corners(), place);
  });
});

describe('A zoom of a video without a point', () => {
  it.each([
    ['setZoom', (zoom) => viewport.setZoom(zoom)],
    ['its framing', (zoom) => viewport.setViewFraming({ zoom })],
  ])(
    'is about the centre of the viewport, also after a zoom at a point, by %s',
    async (_name, setZoom) => {
      await pane.setDisplaySets({ displaySetId: FIRST });
      viewport.setViewState({ rotation: 30 });
      viewport.setZoom(3, [70, 40]);

      const point = centreOfPane();

      setZoom(2);
      expect(viewport.getZoom()).toBe(2);
      expectPoint(centreOfPane(), point);
      setZoom(5);
      expectPoint(centreOfPane(), point);
    }
  );
});

describe('A reset of the view of a video', () => {
  it('shows the whole video again, on the same frame and with the same look', async () => {
    const resets = pane.recordEvents(Events.CAMERA_RESET);

    await pane.setDisplaySets({ displaySetId: FIRST });
    await viewport.setFrameNumber(30);
    viewport.setDisplaySetAppearance({ invert: true });
    viewport.setZoom(3, [50, 60]);
    viewport.setViewState({ rotation: 45 });

    expect(viewport.resetViewState()).toBe(true);
    expect([viewport.getZoom(), viewport.getPan()]).toEqual([1, [0, 0]]);
    expect(viewport.getViewState().rotation).toBe(0);
    expect(viewport.getFrameNumber()).toBe(30);
    expect(pane.videoOf().style.filter).toBe('invert(1)');
    expect(resets).toHaveLength(1);
  });
});

describe('A video whose viewport changes its size', () => {
  let cameras;

  beforeEach(async () => {
    await pane.setDisplaySets({ displaySetId: FIRST });
    await viewport.setFrameNumber(30);
    cameras = pane.recordEvents(Events.CAMERA_MODIFIED);
  });

  it.each([
    ['at the fit', 0, () => undefined],
    ['zoomed about a point', 0, () => viewport.setZoom(3, [70, 40])],
    [
      'zoomed, panned and turned',
      30,
      () => {
        viewport.setZoom(2);
        viewport.setPan([35, -20]);
        viewport.setViewState({ rotation: 30 });
      },
    ],
  ])(
    'keeps the point in the middle and the height of the picture that shows, %s',
    (_name, rotation, change) => {
      change();

      const centre = centreOfPane();
      const { parallelScale } = viewport.getResolvedView().toICamera();

      for (const [width, height] of [
        [250, 300],
        [250, 450],
        [640, 200],
        [PANE.width, PANE.height],
      ]) {
        cameras.length = 0;
        pane.resizeTo(width, height);

        expectPoint(centreOfPane(), centre);
        expect(
          viewport.getResolvedView().toICamera().parallelScale
        ).toBeCloseTo(parallelScale, 6);
        expect(viewport.getViewState().rotation).toBe(rotation);
        expect(cameras.map(({ cause }) => cause)).toEqual(['resize']);
      }
    }
  );

  it('lays the video element out for the new size', () => {
    pane.resizeTo(400, 600);

    expect(magnification()).toBeCloseTo(FIT * 2, 6);
    expect(pane.videoOf().style.width).toBe(`${VIDEO.width * FIT * 2}px`);
  });

  it('still fills the viewport when it was stretched to it', () => {
    viewport.setDisplaySetAppearance({ objectFit: 'fill' });
    pane.resizeTo(250, 450);

    const { left, top, width, height } = pane.videoOf().style;

    expect([left, top, width, height]).toEqual([
      '0px',
      '0px',
      '250px',
      '450px',
    ]);
    expectPoint(
      viewport.worldToCanvas([VIDEO.width, VIDEO.height, 0]),
      [250, 450]
    );
  });

  it('changes nothing when the size is the same, and keeps the frame', () => {
    const { standIn } = pane.videoOf();

    standIn.seeks.length = 0;
    pane.resizeTo(PANE.width, PANE.height);
    expect(cameras).toEqual([]);

    pane.resizeTo(250, 300);
    expect(standIn.seeks).toEqual([]);
    expect(viewport.getFrameNumber()).toBe(30);
  });

  it('fits again when the application asks for it', () => {
    viewport.setZoom(3);
    pane.element.style.width = '250px';
    viewport.resizeForRenderingEngine({ keepCamera: false });

    expect(viewport.getZoom()).toBe(1);
  });
});

describe('A video that closes', () => {
  it('goes with its request, and nothing that it does later reaches the viewport', async () => {
    const newImages = pane.recordEvents(Events.NEW_IMAGE);
    const rendered = pane.recordEvents(Events.IMAGE_RENDERED);

    await pane.setDisplaySets({ displaySetId: FIRST });

    const video = pane.videoOf();

    await viewport.play();
    viewport.render();
    newImages.length = 0;
    rendered.length = 0;
    viewport.destroy();

    expect(video.isConnected).toBe(false);
    expect(video.paused).toBe(true);
    expect(video.hasAttribute('src')).toBe(false);

    await video.play();
    await video.standIn.playTo(9);
    video.dispatchEvent(new Event('seeked'));
    video.dispatchEvent(new Event('pause'));
    await animationFrames();

    expect(newImages).toEqual([]);
    expect(rendered).toEqual([]);
  });

  it('leaves a viewport that takes every call', async () => {
    await pane.setDisplaySets({ displaySetId: FIRST });
    viewport.destroy();

    viewport.destroy();
    viewport.pause();
    viewport.render();
    viewport.resize();
    await viewport.play();
    await viewport.setFrameNumber(3);

    expect(viewport.resetViewState()).toBe(false);
    expect(viewport.isPlaying()).toBe(false);
    expect(viewport.getActors()).toEqual([]);
  });

  it('hands the frames, the events and the frame range to the video under it', async () => {
    await pane.setDisplaySets(
      { displaySetId: FIRST },
      { displaySetId: SECOND }
    );

    const [first, second] = [FIRST, SECOND].map(pane.videoOf);

    viewport.removeDisplaySet(FIRST);

    const newImages = pane.recordEvents(Events.NEW_IMAGE);

    first.dispatchEvent(new Event('seeked'));
    expect(newImages).toEqual([]);

    await viewport.setFrameNumber(8);
    expect(
      newImages.map(({ displaySetId, sliceIndex }) => [
        displaySetId,
        sliceIndex,
      ])
    ).toEqual([[SECOND, 7]]);
    expect(second.currentTime).toBeCloseTo(7.5 / VIDEO.fps, 6);
  });
});

describe('A video viewport that shows nothing', () => {
  it('answers without a video, and takes the calls of a player', async () => {
    await viewport.play();
    viewport.pause();
    viewport.scroll(1);
    await viewport.setFrameNumber(3);
    viewport.setPlaybackRate(2);
    viewport.setPan([5, 5]);
    viewport.render();
    await animationFrames();

    expect(viewport.isPlaying()).toBe(false);
    expect(viewport.getFrameNumber()).toBe(1);
    expect(viewport.getNumberOfFrames()).toBe(0);
    expect(viewport.getFrameRate()).toBe(0);
    expect(viewport.getImageIds()).toEqual([]);
    expect(viewport.getCurrentImageId()).toBeUndefined();
    expect(viewport.getSourceDisplaySetId()).toBeUndefined();
    expect(viewport.getPan()).toEqual([0, 0]);
  });
});
