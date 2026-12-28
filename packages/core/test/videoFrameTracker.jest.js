import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import VideoFrameTracker from '../src/RenderingEngine/Viewports/Video/VideoFrameTracker';

/** A video of 50 frames, whose picture the test moves. */
function createVideo() {
  const element = document.createElement('video');

  Object.defineProperty(element, 'paused', { value: true, writable: true });

  return {
    element,
    picture: { frameNumber: 1, isSeeking: false, dropPixels: jest.fn() },
    frameRange: [1, 50],
  };
}

describe('The tracker of the frames of a video', () => {
  let video;
  let told;
  let tracker;

  /** What the tracker told since the last call. */
  const news = () => told.splice(0);

  beforeEach(() => {
    video = createVideo();
    told = [];
    tracker = new VideoFrameTracker({
      getVideo: () => video,
      getFrameNumber: () => tracker.frameNumber,
      isDestroyed: () => false,
      onTimeChanged: () => told.push('time'),
      onSeekChanged: () => told.push('seek'),
      onSeekFailed: (error) => told.push(error),
      onPlaybackFrame: () => told.push('playback'),
      onNewFrame: (frameNumber, cause) => told.push([frameNumber, cause]),
      onSameFrame: () => told.push('same'),
    });
    tracker.track();
    tracker.tellMountedFrame();
  });

  it('tells of the first frame of a view as a mount, and of the next ones as navigation', () => {
    expect(news()).toEqual(['time', 'seek', [1, 'mount']]);

    tracker.tellMountedFrame();
    expect(news()).toEqual([]);

    video.picture.onStill(8);
    expect(news()).toEqual(['time', 'seek', 'seek', [8, 'navigation']]);

    tracker.startView();
    video.picture.onStill(8);
    expect(news()).toEqual(['time', 'seek', 'seek', [8, 'mount']]);
  });

  it('leaves the frame of a mount that seeks to the end of the seek', () => {
    tracker.startView();
    news();
    video.picture.isSeeking = true;
    tracker.tellMountedFrame();
    expect(news()).toEqual([]);
  });

  it('knows the frame on display while the browser seeks another one', () => {
    video.picture.frameNumber = 20;
    expect(tracker.isAwaitingFrame).toBe(false);

    video.picture.isSeeking = true;
    expect(tracker.frameNumber).toBe(20);
    expect(tracker.displayedFrameNumber).toBe(1);
    expect(tracker.isAwaitingFrame).toBe(true);

    video.picture.isSeeking = false;
    expect(tracker.displayedFrameNumber).toBe(20);
    expect(tracker.isAwaitingFrame).toBe(false);
  });

  it('leaves a frame of playback to the viewport, and tells of the passing frame of a seek', () => {
    news();
    video.element.paused = false;
    video.picture.onFrame(5);
    expect(news()).toEqual(['playback']);

    video.element.paused = true;
    video.picture.onFrame(6);
    expect(news()).toEqual(['seek', 'seek', [6, 'navigation']]);
  });

  it('says that the picture stands still on the frame that is known', () => {
    news();
    video.picture.onStill(1);
    expect(news()).toEqual(['time', 'seek', 'same']);
  });

  it('stays between the first and the last frame', () => {
    news();
    video.picture.onStill(51);
    expect(news()).toContainEqual([50, 'navigation']);
    video.picture.frameNumber = 0;
    expect(tracker.frameNumber).toBe(1);
  });

  it('tells of the frame of a pause, unless a seek follows', () => {
    news();
    video.picture.frameNumber = 9;
    video.element.dispatchEvent(new Event('pause'));
    expect(news()).toEqual(['time', 'seek', 'seek', [9, 'navigation']]);

    video.picture.frameNumber = 10;
    video.picture.isSeeking = true;
    video.element.dispatchEvent(new Event('pause'));
    expect(news()).toEqual(['time']);
  });

  it('hears nothing more of a video once another one takes its place', () => {
    const first = video;

    video = createVideo();
    tracker.track();
    news();
    ['loadedmetadata', 'timeupdate', 'pause', 'seeking'].forEach((type) =>
      first.element.dispatchEvent(new Event(type))
    );
    expect(news()).toEqual([]);
    expect(first.picture.onFrame).toBeUndefined();
    expect(first.picture.onStill).toBeUndefined();
    expect(first.picture.onFailed).toBeUndefined();

    video.element.dispatchEvent(new Event('timeupdate'));
    expect(news()).toEqual(['time']);
  });

  it('tells nothing for a viewport that has no video, as after its end', () => {
    const { picture, element } = video;

    video = undefined;
    news();
    element.dispatchEvent(new Event('pause'));
    tracker.tellPausedFrame();
    tracker.track();
    tracker.tell(4);
    expect(news()).toEqual([]);
    expect(tracker.frameNumber).toBe(1);

    tracker.untrack();
    expect(picture.onStill).toBeUndefined();
  });
});
