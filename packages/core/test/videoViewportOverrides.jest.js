import { afterEach, describe, expect, it } from '@jest/globals';
import { Enums } from '../src/index';
import VideoViewport from '../src/RenderingEngine/Viewports/Video/VideoViewport';
import { recordOverridableSteps } from './utils/recordOverridableSteps';
import {
  FIRST,
  SECOND,
  VIDEO,
  animationFrames,
  createVideoPane,
  frameId,
} from './utils/videoStandIn';

const { Events, ViewportStatus } = Enums;

/**
 * What a class of an application gets when it extends the video viewport and
 * overrides a public or a protected member: the answer or the step shows
 * everywhere where 6.0.0-beta.33 asked for it, and nowhere else. The class
 * hands work to parts, which do not know the viewport, so these tests see when
 * one of them is given something else than the member answers.
 */

let pane;

/** Mounts the first video, and others, on a viewport of a class. */
async function mount(ViewportClass, ...others) {
  pane = createVideoPane({ ViewportClass });
  await pane.setDisplaySets(
    ...[FIRST, ...others].map((displaySetId) => ({ displaySetId }))
  );

  return pane.viewport;
}

/** Lets the seeks end that a call has started. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

afterEach(() => pane.close());

describe('An answer that a class of an application gives in a video viewport', () => {
  it('getFrameNumber: is the frame of the image, the references and the events', async () => {
    class Mine extends VideoViewport {
      getFrameNumber() {
        return super.getFrameNumber() + 10;
      }
    }
    pane = createVideoPane({ ViewportClass: Mine });

    const { viewport } = pane;
    const images = pane.recordEvents(Events.NEW_IMAGE);
    const renders = pane.recordEvents(Events.IMAGE_RENDERED);

    await pane.setDisplaySets({ displaySetId: FIRST });
    await animationFrames();

    const shown = frameId(FIRST, 11);

    expect(images.map(({ sliceIndex }) => sliceIndex)).toEqual([10]);
    expect(renders.at(-1).imageIndex).toBe(10);
    expect(viewport.getCurrentImageIdIndex()).toBe(10);
    expect(viewport.getSliceIndex()).toBe(10);
    expect(viewport.getCurrentImageId()).toBe(shown);
    expect(viewport.getViewReferenceId()).toBe(`videoId:${shown}`);
    expect(viewport.getViewReference()).toMatchObject({
      dimensionGroupNumber: 11,
      referencedImageId: shown,
      sliceIndex: 10,
    });
    expect(viewport.isReferenceViewable({ referencedImageId: shown })).toBe(
      true
    );
    expect(
      viewport.isReferenceViewable({ referencedImageId: frameId(FIRST, 1) })
    ).toBe(false);
  });

  it('getFrameNumber: is the frame that a pause and playback tell of', async () => {
    class Mine extends VideoViewport {
      getFrameNumber() {
        return super.getFrameNumber() + 10;
      }
    }
    const viewport = await mount(Mine);
    const images = pane.recordEvents(Events.NEW_IMAGE);

    await viewport.play();
    await pane.videoOf().standIn.playTo(13);
    expect(images.at(-1).sliceIndex).toBe(22);
    pane.videoOf().standIn.clockTo(15);
    viewport.pause();
    expect(images.at(-1).sliceIndex).toBe(24);
  });

  it('getVideoElement: is the video that plays, pauses, is measured and drawn', async () => {
    const own = { paused: false, videoWidth: 400, videoHeight: 100 };

    class Mine extends VideoViewport {
      getVideoElement() {
        return this.own ?? super.getVideoElement();
      }
    }
    const viewport = await mount(Mine);
    const renders = pane.recordEvents(Events.IMAGE_RENDERED);
    let pauses = 0;

    viewport.own = Object.assign(own, {
      currentTime: 3,
      duration: 4,
      pause: () => {
        pauses += 1;
        own.paused = true;
      },
    });
    expect(viewport.isPlaying()).toBe(true);
    expect(viewport.getViewReference().multiSliceReference.sliceIndex).toBe(
      VIDEO.frames - 1
    );
    // 400 by 100 pixels of video fill the 400 by 300 of the pane at one to one.
    expect(viewport.worldToCanvas([400, 100, 0])).toEqual([400, 200]);
    viewport.pause();
    expect(pauses).toBe(1);
    expect(viewport.isPlaying()).toBe(false);
    viewport.render();
    await animationFrames();
    expect(renders.at(-1)).toMatchObject({ time: 3, duration: 4 });
    viewport.own = undefined;
  });

  it('getVideoElement: without one there is no view, no image event and no playback', async () => {
    class Mine extends VideoViewport {
      getVideoElement() {
        return undefined;
      }
    }
    pane = createVideoPane({ ViewportClass: Mine });

    const { viewport } = pane;
    const images = pane.recordEvents(Events.NEW_IMAGE);
    const renders = pane.recordEvents(Events.IMAGE_RENDERED);

    await pane.setDisplaySets({ displaySetId: FIRST });
    await viewport.play();
    viewport.pause();
    await animationFrames();
    expect([images, renders]).toEqual([[], []]);
    expect(viewport.getResolvedView()).toBeUndefined();
    expect(viewport.isPlaying()).toBe(false);
    // The frame number comes from the video of the mount.
    expect(viewport.getFrameNumber()).toBe(1);
  });

  it('getVideoData: gives the frames, their rate and the range of the frame number', async () => {
    class Mine extends VideoViewport {
      getVideoData() {
        const data = super.getVideoData();

        return (
          data && { ...data, numberOfFrames: 9, frameRange: [3, 9], fps: 5 }
        );
      }
    }
    const viewport = await mount(Mine);
    const images = pane.recordEvents(Events.NEW_IMAGE);

    expect(viewport.getFrameNumber()).toBe(3);
    expect(viewport.getNumberOfFrames()).toBe(9);
    expect(viewport.getNumberOfSlices()).toBe(9);
    expect(viewport.getImageIds()).toHaveLength(9);
    expect(viewport.getFrameRate()).toBe(5);
    await viewport.setFrameNumber(6);
    // The middle of frame 6 at 5 frames a second.
    expect(pane.videoOf().currentTime).toBeCloseTo(1.1, 1);
    expect(images.at(-1)).toMatchObject({ numberOfSlices: 9 });
  });

  it('getCurrentBinding: is the video that a call without an id means', async () => {
    class Mine extends VideoViewport {
      getCurrentBinding() {
        return this.bindings.get(SECOND) ?? super.getCurrentBinding();
      }
    }
    const viewport = await mount(Mine, SECOND);
    const images = pane.recordEvents(Events.NEW_IMAGE);

    expect(viewport.getSourceDisplaySetId()).toBe(SECOND);
    expect(viewport.getCurrentImageId()).toBe(frameId(SECOND, 1));
    expect(viewport.getFrameOfReferenceUID()).toBe(`frame of ${SECOND}`);
    viewport.setPlaybackRate(2);
    expect(pane.videoOf(SECOND).playbackRate).toBe(2);
    expect(pane.videoOf(FIRST).playbackRate).toBe(1);
    await viewport.setFrameNumber(4);
    expect(images.at(-1)).toMatchObject({
      displaySetId: SECOND,
      imageId: frameId(SECOND, 4),
    });
  });

  it('getSourceDisplaySetId and isPlaying: show in the playback rate only', async () => {
    class Mine extends VideoViewport {
      getSourceDisplaySetId() {
        return SECOND;
      }
      isPlaying() {
        return true;
      }
    }
    const viewport = await mount(Mine, SECOND);
    const images = pane.recordEvents(Events.NEW_IMAGE);

    viewport.setPlaybackRate(2);
    expect(pane.videoOf(SECOND).playbackRate).toBe(2);
    await viewport.setFrameNumber(4);
    expect(images.at(-1).displaySetId).toBe(FIRST);
    expect(viewport.getViewReference()).toMatchObject({
      displaySetId: FIRST,
      multiSliceReference: undefined,
    });
  });

  it('getPlaybackFrameRange, getScrollStepFrames and getImageIds: show in the range of a reference and in the slices', async () => {
    class Mine extends VideoViewport {
      getPlaybackFrameRange() {
        return [2, 7];
      }
      getScrollStepFrames() {
        return 5;
      }
      getImageIds() {
        return super.getImageIds().slice(0, 20);
      }
    }
    const viewport = await mount(Mine);

    await viewport.setFrameNumber(11);
    expect(viewport.getSliceIndex()).toBe(2);
    expect(viewport.getNumberOfSlices()).toBe(4);
    await viewport.play();
    expect(viewport.getViewReference()).toMatchObject({
      sliceIndex: 1,
      multiSliceReference: { sliceIndex: 6 },
    });
  });

  it('getResolvedView: gives the zoom, the pan, the camera of a reference and of the events', async () => {
    class Mine extends VideoViewport {
      getResolvedView() {
        const view = super.getResolvedView();

        return (
          view &&
          Object.create(view, {
            zoom: { value: 7 },
            canvasPan: { value: [8, 9] },
            toICamera: {
              value: () => ({ ...view.toICamera(), focalPoint: [1, 2, 3] }),
            },
          })
        );
      }
    }
    const viewport = await mount(Mine);

    expect(viewport.getZoom()).toBe(7);
    expect(viewport.getPan()).toEqual([8, 9]);
    expect(viewport.getViewReference().cameraFocalPoint).toEqual([1, 2, 3]);
  });

  it('onPlaybackFrame: takes a frame of playback, and a frame that a seek shows is told of without it', async () => {
    const taken = [];

    class Mine extends VideoViewport {
      onPlaybackFrame() {
        taken.push(this.getFrameNumber());
      }
    }
    const viewport = await mount(Mine);
    const images = pane.recordEvents(Events.NEW_IMAGE);

    await viewport.play();
    await pane.videoOf().standIn.playTo(13);
    expect(taken).toContain(13);
    expect(images).toEqual([]);
    viewport.pause();
    await viewport.setFrameNumber(20);
    expect(images.at(-1).sliceIndex).toBe(19);
  });

  it('removeDisplaySetBinding: still reads the frame on display while the viewport is destroyed', async () => {
    const frames = [];

    class Mine extends VideoViewport {
      removeDisplaySetBinding(displaySetId) {
        frames.push(this.getFrameNumber());
        super.removeDisplaySetBinding(displaySetId);
      }
    }
    const viewport = await mount(Mine);

    await viewport.setFrameNumber(20);
    viewport.destroy();
    expect(frames).toEqual([20]);
  });

  it('setRendered: is told of each draw, and the seek still shows in the status', async () => {
    let draws = 0;

    class Mine extends VideoViewport {
      setRendered() {
        draws += 1;
        super.setRendered();
      }
    }
    const viewport = await mount(Mine);
    const { standIn } = pane.videoOf();

    await animationFrames();
    expect(draws).toBeGreaterThan(0);
    standIn.holdSeeks = true;
    viewport.setFrameNumber(20);
    await animationFrames();
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
    standIn.landSeek();
    await animationFrames();
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });
});

describe('The steps of a video viewport that a class of an application can override', () => {
  it('come in one order for each call', async () => {
    const { Recorded, stepsOf } = recordOverridableSteps(VideoViewport, [
      'addLoadedData',
      'applyMountedAppearance',
      'applyPendingViewFraming',
      'modified',
      'onDestroy',
      'onPlaybackFrame',
      'queueAddDisplaySet',
      'removeAllData',
      'removeDisplaySetBinding',
      'render',
      'resizeBindings',
      'resolveAddRole',
      'seek',
      'setAppearanceState',
      'setFrameNumber',
      'setViewState',
      'stageMountedAppearance',
      'startSetDisplaySets',
      'takePendingViewFraming',
      'triggerCameraModifiedEvent',
      'triggerCameraResetEvent',
      'triggerDisplaySetsChanged',
    ]);
    const viewport = await mount(Recorded);

    /** The steps of a call, and of the seek that it starts. */
    const stepsOfAll = (act) =>
      stepsOf(async () => {
        await act();
        await settle();
      });
    const mountOf =
      'stageMountedAppearance addLoadedData render applyMountedAppearance';
    const seekOf =
      'setFrameNumber seek setViewState modified render triggerCameraModifiedEvent';

    expect({
      set: await stepsOfAll(() =>
        pane.setDisplaySets({
          displaySetId: FIRST,
          options: { frameNumber: 3 },
        })
      ),
      add: await stepsOfAll(() => pane.addDisplaySet(SECOND)),
      frame: await stepsOfAll(() => viewport.setFrameNumber(7)),
      view: await stepsOf(() => viewport.setViewState({ rotation: 90 })),
      reset: await stepsOf(() => viewport.resetViewState()),
      resize: await stepsOf(() => pane.resizeTo(200, 200)),
      look: await stepsOf(() =>
        viewport.setDisplaySetAppearance({ opacity: 0.5 })
      ),
      remove: await stepsOf(() => viewport.removeDisplaySet(SECOND)),
      destroy: await stepsOf(() => viewport.destroy()),
    }).toEqual({
      // The last `render` is the one of the frame that the seek shows.
      set: `startSetDisplaySets removeAllData removeDisplaySetBinding render ${mountOf} modified render ${seekOf} triggerDisplaySetsChanged render`,
      add: `queueAddDisplaySet resolveAddRole ${mountOf} triggerDisplaySetsChanged`,
      frame: `${seekOf} render`,
      view: 'setViewState modified render triggerCameraModifiedEvent',
      reset:
        'modified render triggerCameraModifiedEvent triggerCameraResetEvent',
      resize:
        'takePendingViewFraming resizeBindings modified render triggerCameraModifiedEvent applyPendingViewFraming',
      look: 'setAppearanceState render',
      remove: 'removeDisplaySetBinding render triggerDisplaySetsChanged',
      destroy: 'removeDisplaySetBinding onDestroy',
    });
  });
});
