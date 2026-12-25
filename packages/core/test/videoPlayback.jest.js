import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Enums } from '../src/index';
import {
  FIRST,
  SECOND,
  VIDEO,
  animationFrames,
  createVideoPane,
  frameId,
} from './utils/videoStandIn';

const { Events, ViewportStatus } = Enums;

let pane;
let viewport;
let video;
/** The frame numbers that NEW_IMAGE named since the video opened. */
let shown;

/**
 * Lets a pause or a seek of the stand-in and what follows from it end. Each
 * turn starts after the timers of the turn before, so a machine that stands
 * still for a moment does not change the order, as it does with a time.
 */
const landed = async () => {
  for (let turn = 0; turn < 8; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

beforeEach(async () => {
  pane = createVideoPane();
  ({ viewport } = pane);
  await pane.setDisplaySets({ displaySetId: FIRST });
  await animationFrames();
  video = pane.videoOf();
  shown = [];
  pane.element.addEventListener(Events.NEW_IMAGE, ({ detail }) =>
    shown.push(detail.sliceIndex + 1)
  );
});

afterEach(() => pane.close());

describe('A video that plays', () => {
  it('tells of each frame once, and draws once for it', async () => {
    const rendered = pane.recordEvents(Events.IMAGE_RENDERED);

    await viewport.play();
    await video.standIn.playTo(4);
    await video.standIn.playTo(4);
    await video.standIn.playTo(5);

    expect(viewport.isPlaying()).toBe(true);
    expect(shown).toEqual([4, 5]);
    expect(
      rendered.map(({ imageIndex, numberOfSlices, time, duration }) => ({
        imageIndex,
        numberOfSlices,
        time,
        duration,
      }))
    ).toEqual(
      [4, 5].map((frame) => ({
        imageIndex: frame - 1,
        numberOfSlices: VIDEO.frames,
        time: (frame - 0.5) / VIDEO.fps,
        duration: VIDEO.frames / VIDEO.fps,
      }))
    );
  });

  it('names one frame everywhere once it is paused, and stays there', async () => {
    await viewport.play();
    await video.standIn.playTo(12);
    viewport.pause();
    await landed();

    expect(viewport.isPlaying()).toBe(false);
    expect(viewport.getFrameNumber()).toBe(12);
    expect(viewport.getCurrentImageIdIndex()).toBe(11);
    expect(viewport.getCurrentImageId()).toBe(frameId(FIRST, 12));
    expect(viewport.getViewReference()).toMatchObject({
      sliceIndex: 11,
      dimensionGroupNumber: 12,
      referencedImageId: frameId(FIRST, 12),
      multiSliceReference: undefined,
    });
    expect(shown).toEqual([12]);
  });

  it('stops at its last frame without loop', async () => {
    viewport.setDisplaySetAppearance({ loop: false });
    await viewport.play();
    await video.standIn.playTo(VIDEO.frames - 1);
    await video.standIn.end();

    expect(viewport.isPlaying()).toBe(false);
    expect(viewport.getFrameNumber()).toBe(VIDEO.frames);
    expect(shown).toEqual([VIDEO.frames - 1, VIDEO.frames]);
  });

  it.each([
    ['a zoom', () => viewport.setZoom(2)],
    ['a pan', () => viewport.setPan([10, 5])],
    ['a turn', () => viewport.setViewState({ rotation: 90 })],
    [
      'a window',
      () =>
        viewport.setDisplaySetAppearance({
          voiRange: { lower: 20, upper: 90 },
        }),
    ],
    ['another size', () => pane.resizeTo(300, 200)],
    ['a reset', () => viewport.resetViewState()],
  ])('goes on through %s, without a seek', async (_name, change) => {
    await viewport.play();
    await video.standIn.playTo(20);
    video.standIn.seeks.length = 0;
    // The video has gone on since the viewport last read its time.
    video.standIn.clockTo(25);
    change();

    expect(video.standIn.seeks).toEqual([]);
    expect(viewport.isPlaying()).toBe(true);
    expect(viewport.getFrameNumber()).toBe(25);
  });

  it('names its frame also when the browser pauses it, as for a page in the background', async () => {
    await viewport.play();
    await video.standIn.playTo(20);
    video.standIn.clockTo(21);
    video.pause();
    await landed();

    expect(viewport.isPlaying()).toBe(false);
    expect(viewport.getFrameNumber()).toBe(21);
    expect(shown).toEqual([20, 21]);
  });

  it('stops for a scroll, on the frame beside the one that showed', async () => {
    await viewport.play();
    await video.standIn.playTo(20);
    viewport.scroll(1);
    await landed();

    expect(viewport.isPlaying()).toBe(false);
    expect(viewport.getFrameNumber()).toBe(21);
  });

  it('keeps its state when the rate changes', async () => {
    viewport.setPlaybackRate(2);
    expect(viewport.isPlaying()).toBe(false);

    await viewport.play();
    viewport.setPlaybackRate(0.01);
    expect(video.playbackRate).toBe(1 / 16);
    expect(viewport.isPlaying()).toBe(true);
  });
});

describe('A video that plays a range of frames', () => {
  beforeEach(() => viewport.setViewState({ frameRange: [10, 20] }));

  it.each([
    ['after its last frame', 21],
    ['before its first frame', 4],
  ])(
    'goes to the first frame of the range from a frame %s, and tells of no frame outside',
    async (_name, outside) => {
      await viewport.play();
      await video.standIn.playTo(outside);
      await landed();
      await animationFrames();

      expect(viewport.getFrameNumber()).toBe(10);
      expect(viewport.isPlaying()).toBe(true);
      expect(shown).not.toContain(outside);
    }
  );

  it('plays its first and its last frame', async () => {
    await viewport.play();
    video.standIn.seeks.length = 0;
    await video.standIn.playTo(10);
    await video.standIn.playTo(20);

    expect(shown).toEqual([10, 20]);
    expect(video.standIn.seeks).toEqual([]);
  });

  it('refers to the whole range while it plays, and to one frame once it is paused', async () => {
    await viewport.play();
    await video.standIn.playTo(15);

    expect(viewport.getViewReference()).toMatchObject({
      sliceIndex: 9,
      referencedImageId: frameId(FIRST, 10),
      multiSliceReference: {
        sliceIndex: 19,
        dimensionGroupNumber: 20,
        referencedImageId: frameId(FIRST, 20),
      },
    });

    viewport.pause();
    await landed();
    expect(viewport.getViewReference()).toMatchObject({
      sliceIndex: 14,
      multiSliceReference: undefined,
    });
  });

  it('still goes to a frame outside the range while it is paused', async () => {
    await viewport.setFrameNumber(40);
    viewport.scroll(1);
    await landed();

    expect(viewport.getFrameNumber()).toBe(41);
    expect(shown).toEqual([40, 41]);
  });

  it('plays the whole video again after a reset, and after another video', async () => {
    viewport.resetViewState();
    await viewport.play();
    await video.standIn.playTo(30);
    expect(viewport.getFrameNumber()).toBe(30);

    viewport.setViewState({ frameRange: [10, 20] });
    await pane.setDisplaySets({ displaySetId: SECOND });
    await viewport.play();
    await pane.videoOf(SECOND).standIn.playTo(30);
    expect(viewport.getFrameNumber()).toBe(30);
  });
});

describe('A video that is asked for a frame', () => {
  it('keeps the frame on display until the other one shows, and says which is which', async () => {
    await viewport.setFrameNumber(5);
    video.standIn.holdSeeks = true;
    shown.length = 0;

    let isShown = false;
    const wait = viewport.setFrameNumber(30).then(() => {
      isShown = true;
    });

    await animationFrames();

    expect(isShown).toBe(false);
    expect(viewport.getFrameNumber()).toBe(30);
    expect(viewport.getCurrentImageIdIndex()).toBe(29);
    expect(viewport.getCurrentImageId()).toBe(frameId(FIRST, 5));
    expect(viewport.getViewReference().sliceIndex).toBe(4);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
    expect(shown).toEqual([]);

    video.standIn.landSeek();
    await wait;

    expect(viewport.getCurrentImageId()).toBe(frameId(FIRST, 30));
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    expect(shown).toEqual([30]);
  });

  it('goes to the frame of a stored reference', async () => {
    const reference = viewport.getViewReference({ sliceIndex: 23 });

    await viewport.setFrameNumber(2);
    viewport.setViewReference(reference);
    await landed();
    expect(viewport.getFrameNumber()).toBe(24);

    viewport.setViewReference({ sliceIndex: 6 });
    await landed();
    expect(viewport.getFrameNumber()).toBe(7);
  });

  it('stays between its first and its last frame', async () => {
    await viewport.setFrameNumber(1000);
    expect(viewport.getFrameNumber()).toBe(VIDEO.frames);

    await viewport.setFrameNumber(-3);
    expect(viewport.getFrameNumber()).toBe(1);
  });

  it('shows a reference to one frame there, one to a range on each of its frames, and one to the video on all', async () => {
    const uri = FIRST.replace('wadors:', '').replace(/\/frames\/1$/, '');
    const viewableOn = async (frame) => {
      await viewport.setFrameNumber(frame);

      return ['', '/frames/7', '/frames/3-9'].map((frames) =>
        viewport.isReferenceViewable({ referencedImageURI: `${uri}${frames}` })
      );
    };

    expect(await viewableOn(2)).toEqual([true, false, false]);
    expect(await viewableOn(3)).toEqual([true, false, true]);
    expect(await viewableOn(7)).toEqual([true, true, true]);
    expect(await viewableOn(9)).toEqual([true, false, true]);
    expect(await viewableOn(10)).toEqual([true, false, false]);
    expect(
      viewport.isReferenceViewable(
        { referencedImageURI: `${uri}/frames/7` },
        { withNavigation: true }
      )
    ).toBe(true);

    // Nothing of another video of the same series.
    const other = SECOND.replace('wadors:', '').replace(/\/frames\/1$/, '');

    for (const frames of ['', '/frames/7']) {
      expect(
        viewport.isReferenceViewable(
          { referencedImageURI: `${other}${frames}` },
          { withNavigation: true }
        )
      ).toBe(false);
    }
  });
});
