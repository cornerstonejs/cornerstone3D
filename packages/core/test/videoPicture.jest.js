import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import VideoPicture from '../src/RenderingEngine/Viewports/Video/VideoPicture';
import {
  getSeekTimeSeconds,
  timeSecondsToFrameNumber,
} from '../src/utilities/VideoUtilities';

const FPS = 10;
const FRAMES = 50;

/**
 * A video element whose browser the test plays: the clock, the seeks and the
 * paints happen when the test says so. The real ones are covered in
 * `tests/vitest-browser/videoFrames.browser.test.ts`.
 */
function createVideo({ reportsPaints = true, seekable } = {}) {
  const video = document.createElement('video');
  const paints = new Map();
  const seeks = [];
  let clock = 0;
  let paused = true;
  let nextHandle = 1;

  Object.defineProperty(video, 'videoWidth', { value: 4 });
  Object.defineProperty(video, 'videoHeight', { value: 2 });
  Object.defineProperty(video, 'readyState', { value: 4 });
  Object.defineProperty(video, 'duration', { value: FRAMES / FPS });
  if (seekable) {
    Object.defineProperty(video, 'seekable', {
      value: {
        length: seekable.length,
        start: (index) => seekable[index][0],
        end: (index) => seekable[index][1],
      },
    });
  }
  Object.defineProperty(video, 'ended', { value: false, writable: true });
  Object.defineProperty(video, 'seeking', { value: false, writable: true });
  Object.defineProperty(video, 'error', { value: null, writable: true });
  Object.defineProperty(video, 'paused', { get: () => paused });
  Object.defineProperty(video, 'currentTime', {
    get: () => clock,
    set: (time) => {
      clock = time;
      video.seeking = true;
      seeks.push(time);
    },
  });
  video.play = () => {
    paused = false;
    video.dispatchEvent(new Event('play'));

    return Promise.resolve();
  };
  video.pause = () => {
    paused = true;
    video.dispatchEvent(new Event('pause'));
  };

  if (reportsPaints) {
    video.requestVideoFrameCallback = (callback) => {
      paints.set(nextHandle, callback);

      return nextHandle++;
    };
    video.cancelVideoFrameCallback = (handle) => paints.delete(handle);
  }

  return {
    video,
    /** The times written to the element, as frame numbers. */
    soughtFrames: () =>
      seeks.map((time) => timeSecondsToFrameNumber(time, FPS)),
    setClock: (time) => {
      clock = time;
    },
    endSeek: () => {
      video.seeking = false;
      video.dispatchEvent(new Event('seeked'));
    },
    paint: (frameNumber) => {
      const callbacks = [...paints.values()];

      paints.clear();
      callbacks.forEach((callback) =>
        callback(0, {
          mediaTime: (frameNumber - 1) / FPS,
        })
      );
    },
    pendingPaints: () => paints.size,
  };
}

describe('VideoPicture', () => {
  let browser;
  let picture;
  let shown;
  let stills;
  let getContext;

  function openPicture(options) {
    browser = createVideo(options);
    picture = new VideoPicture(browser.video, FPS, FRAMES);
    shown = [];
    stills = [];
    picture.onFrame = (frameNumber) => shown.push(frameNumber);
    picture.onStill = (frameNumber) => stills.push(frameNumber);
  }

  const middleOf = (frameNumber) => (frameNumber - 0.5) / FPS;

  beforeEach(() => {
    jest.useFakeTimers();
    getContext = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: jest.fn() });
    openPicture();
  });

  afterEach(() => {
    picture.dispose();
    getContext.mockRestore();
    jest.useRealTimers();
  });

  describe('a media error', () => {
    const fail = () => {
      browser.video.error = { code: 3, message: 'broken frame' };
      browser.video.dispatchEvent(new Event('error'));
    };

    it('rejects every wait for a frame, and tells once', async () => {
      const failed = jest.fn();

      picture.onFailed = failed;
      picture.seek(middleOf(5));
      const first = picture.whenShown();
      picture.seek(middleOf(6));
      const second = picture.whenShown();

      fail();
      await expect(first).rejects.toThrow('MEDIA_ERR_DECODE (broken frame)');
      await expect(second).rejects.toThrow('MEDIA_ERR_DECODE');
      expect(failed).toHaveBeenCalledTimes(1);
      expect(stills).toEqual([]);
      // The frame before is on the screen, not the one that was asked for.
      expect(picture.isSeeking).toBe(true);
      expect(picture.read(6)).toBeUndefined();
    });

    it('rejects the wait for a later seek, also when the browser does not start it', async () => {
      fail();
      picture.seek(middleOf(8));
      browser.video.seeking = false;

      await expect(picture.whenShown()).rejects.toThrow('MEDIA_ERR_DECODE');
    });

    it('rejects nothing for the frame that shows already', async () => {
      fail();

      await expect(picture.whenShown()).resolves.toBeUndefined();
    });
  });

  describe('a seek of a paused video', () => {
    it('waits for the picture of the seek before it, and the newest one wins', () => {
      picture.seek(middleOf(5));
      picture.seek(middleOf(6));
      picture.seek(middleOf(7));
      expect(browser.soughtFrames()).toEqual([5]);
      expect(picture.frameNumber).toBe(7);

      browser.endSeek();
      expect(browser.soughtFrames()).toEqual([5]);
      browser.paint(5);
      expect(browser.soughtFrames()).toEqual([5, 7]);
      expect(shown).toEqual([5]);
      expect(stills).toEqual([]);

      browser.endSeek();
      browser.paint(7);
      expect(stills).toEqual([7]);
      expect(picture.isSeeking).toBe(false);
    });

    it('does not take a late paint of another frame for its picture', () => {
      picture.seek(middleOf(20));
      browser.endSeek();
      browser.paint(19);
      expect(picture.isSeeking).toBe(true);
      expect(picture.read(20)).toBeUndefined();
      browser.paint(20);
      expect(stills).toEqual([20]);
      expect(picture.read(20)).toBeInstanceOf(HTMLCanvasElement);
    });

    it('ends when the picture came before the end of the seek', () => {
      picture.seek(middleOf(20));
      browser.paint(20);
      expect(stills).toEqual([]);
      browser.endSeek();
      expect(stills).toEqual([20]);
    });

    it('ends without a paint after a while, as of a frame that shows already', () => {
      picture.seek(middleOf(20));
      browser.endSeek();
      jest.advanceTimersByTime(99);
      expect(stills).toEqual([]);
      jest.advanceTimersByTime(1);
      expect(stills).toEqual([20]);
    });

    it('ends at the seeked event in a browser that reports no paints', () => {
      picture.dispose();
      openPicture({ reportsPaints: false });
      picture.seek(middleOf(20));
      picture.seek(middleOf(21));
      expect(browser.soughtFrames()).toEqual([20, 21]);
      browser.endSeek();
      expect(stills).toEqual([21]);
    });

    it('can be followed by another one from a listener', async () => {
      const done = jest.fn();
      let resolved;

      picture.onStill = (frameNumber) => {
        stills.push(frameNumber);

        if (frameNumber === 20) {
          picture.seek(middleOf(30));
          resolved = picture.whenShown().then(done);
        }
      };
      picture.onFrame = () => picture.seek(middleOf(20));
      picture.seek(middleOf(5));
      picture.seek(middleOf(6));
      browser.endSeek();
      browser.paint(5);
      expect(browser.soughtFrames()).toEqual([5, 20]);
      browser.endSeek();
      browser.paint(20);
      expect(browser.soughtFrames()).toEqual([5, 20, 30]);
      await Promise.resolve();
      expect(done).not.toHaveBeenCalled();
      browser.endSeek();
      browser.paint(30);
      await resolved;
      expect(stills).toEqual([20, 30]);
    });

    it('is awaited by whenShown', async () => {
      const done = jest.fn();

      await picture.whenShown();
      picture.seek(middleOf(20));
      picture.whenShown().then(done);
      browser.endSeek();
      await Promise.resolve();
      expect(done).not.toHaveBeenCalled();
      browser.paint(20);
      await Promise.resolve();
      expect(done).toHaveBeenCalled();
    });
  });

  describe('a video that the browser cannot seek', () => {
    // What Chromium names when the server does not support Range requests.
    beforeEach(() => {
      picture.dispose();
      openPicture({ seekable: [[0, 0]] });
    });

    async function playTo(paintedFrame, clockFrame) {
      await picture.play();
      browser.setClock(middleOf(clockFrame));
      browser.paint(paintedFrame);
      browser.video.pause();
      jest.advanceTimersByTime(100);
    }

    it.each([
      ['the frame of the clock', 16],
      ['one before the clock', 17],
      ['one after the clock', 15],
    ])(
      'stays on the painted frame after a pause, %s',
      async (_name, clockFrame) => {
        await playTo(16, clockFrame);

        expect(browser.soughtFrames()).toEqual([]);
        expect(stills).toEqual([16]);
        expect(picture.frameNumber).toBe(16);
        expect(picture.isSeeking).toBe(false);
        expect(picture.read(16)).toBeInstanceOf(HTMLCanvasElement);
      }
    );

    it('can show the frame on display and the first one, and goes to no other', async () => {
      await playTo(16, 17);

      expect(picture.canShow(middleOf(16))).toBe(true);
      expect(picture.canShow(picture.timeSeconds)).toBe(true);
      expect(picture.canShow(middleOf(1))).toBe(true);
      expect(picture.canShow(middleOf(20))).toBe(false);

      picture.goTo(middleOf(16));
      picture.goTo(middleOf(20));
      expect(browser.soughtFrames()).toEqual([]);

      picture.goTo(middleOf(1));
      expect(browser.soughtFrames()).toEqual([1]);
    });

    it('plays on from where it stands', async () => {
      await playTo(16, 17);
      await picture.play();
      browser.setClock(middleOf(20));
      browser.paint(20);

      expect(shown.at(-1)).toBe(20);
      expect(picture.frameNumber).toBe(20);
    });
  });

  it('goes to the times that the browser can seek, and to the end of the video', () => {
    picture.dispose();
    // The second range ends a little before the duration of 5 s.
    openPicture({
      seekable: [
        [0, 1],
        [3, 4.99],
      ],
    });

    expect(picture.canShow(middleOf(5))).toBe(true);
    expect(picture.canShow(middleOf(20))).toBe(false);
    expect(picture.canShow(middleOf(35))).toBe(true);
    expect(picture.canShow(5)).toBe(true);
  });

  describe('playback', () => {
    it('names the painted frame, ahead of the clock or behind it', async () => {
      await picture.play();
      browser.setClock(middleOf(10));
      browser.paint(11);
      expect(picture.frameNumber).toBe(11);
      browser.setClock(middleOf(12));
      expect(picture.frameNumber).toBe(11);
      expect(shown).toEqual([11]);
    });

    it('names the frame of the clock when the paints stop, as in a hidden page', async () => {
      await picture.play();
      browser.setClock(middleOf(10));
      browser.paint(10);
      browser.setClock(middleOf(30));
      expect(picture.frameNumber).toBe(30);
    });

    it('gives the picture of a frame only as copied at its paint', async () => {
      await picture.play();
      browser.setClock(middleOf(10));
      browser.paint(10);
      expect(picture.read(10)).toBeUndefined();
      browser.setClock(middleOf(11));
      browser.paint(11);
      browser.setClock(middleOf(12));
      expect(picture.read(11)).toBeInstanceOf(HTMLCanvasElement);
      expect(picture.read(12)).toBeUndefined();
    });

    it('copies no pictures that nobody reads', async () => {
      const paintAt = (frame) => {
        browser.setClock(middleOf(frame));
        browser.paint(frame);
      };

      await picture.play();
      [10, 11, 12].forEach(paintAt);
      expect(getContext).not.toHaveBeenCalled();
      picture.read(12);
      [13, 14, 15].forEach(paintAt);
      expect(getContext).toHaveBeenCalledTimes(1);
    });

    it('copies no picture while the paint and the clock name two frames, as in Safari and Firefox', async () => {
      await picture.play();
      picture.read(1);
      browser.setClock(middleOf(10));
      browser.paint(11);
      expect(picture.read(11)).toBeUndefined();
      browser.setClock(middleOf(12));
      browser.paint(12);
      expect(picture.read(12)).toBeInstanceOf(HTMLCanvasElement);
    });

    it('counts the time stamps of Firefox on from the start after a loop', async () => {
      await picture.play();
      picture.read(1);
      browser.setClock(middleOf(3));
      browser.paint(FRAMES + 3);
      expect(picture.frameNumber).toBe(3);
      expect(picture.read(3)).toBeInstanceOf(HTMLCanvasElement);
    });

    describe('with the time stamp of each picture, as in Chrome', () => {
      let drawn;
      let stamp;
      let open;

      beforeEach(() => {
        open = 0;
        global.VideoFrame = class {
          constructor() {
            if (stamp === undefined) {
              throw new DOMException('no frame', 'InvalidStateError');
            }

            this.timestamp = stamp;
            open++;
          }

          close() {
            open--;
          }
        };
        drawn = jest.fn();
        getContext.mockReturnValue({ drawImage: drawn });
        picture.dispose();
        openPicture();
      });

      afterEach(() => {
        delete global.VideoFrame;
      });

      const stampOf = (frame) => ((frame - 1) / FPS) * 1e6;

      it('copies it although the clock is behind', async () => {
        await picture.play();
        browser.setClock(middleOf(10));
        picture.read(10);
        stamp = stampOf(11);
        browser.paint(11);
        expect(picture.read(11)).toBeInstanceOf(HTMLCanvasElement);
        expect(drawn.mock.calls[0][0]).toBeInstanceOf(global.VideoFrame);
        expect(open).toBe(0);
      });

      it('copies none when the page hears of the paint after the next frame', async () => {
        await picture.play();
        browser.setClock(middleOf(11));
        picture.read(10);
        stamp = stampOf(12);
        browser.paint(11);
        expect(picture.read(11)).toBeUndefined();
        stamp = stampOf(13);
        browser.paint(13);
        expect(picture.read(13)).toBeInstanceOf(HTMLCanvasElement);
        expect(open).toBe(0);
      });

      it('goes on with them after a picture that could not be taken', async () => {
        await picture.play();
        browser.setClock(middleOf(10));
        picture.read(10);
        stamp = undefined;
        browser.paint(11);
        expect(picture.read(11)).toBeUndefined();
        stamp = stampOf(12);
        browser.paint(12);
        expect(picture.read(12)).toBeInstanceOf(HTMLCanvasElement);
      });

      it('goes by the clock when every stamp is 0', async () => {
        await picture.play();
        browser.setClock(middleOf(10));
        picture.read(10);
        stamp = 0;
        browser.paint(11);
        expect(picture.read(11)).toBeUndefined();
        browser.setClock(middleOf(12));
        browser.paint(12);
        expect(picture.read(12)).toBeInstanceOf(HTMLCanvasElement);
        expect(open).toBe(0);
      });

      it('gives the picture at the first read, while the element shows that frame', async () => {
        await picture.play();
        browser.setClock(middleOf(10));
        stamp = stampOf(11);
        browser.paint(11);
        expect(picture.read(11)).toBeInstanceOf(HTMLCanvasElement);
        stamp = stampOf(12);
        expect(picture.read(12)).toBeInstanceOf(HTMLCanvasElement);
        expect(picture.read(13)).toBeUndefined();
      });

      it('takes nothing from a stamp of 0 before it has seen another one', async () => {
        await picture.play();
        stamp = 0;
        browser.paint(1);
        expect(picture.read(1)).toBeUndefined();
        stamp = stampOf(2);
        browser.paint(2);
        stamp = 0;
        browser.paint(1);
        expect(picture.read(1)).toBeInstanceOf(HTMLCanvasElement);
        expect(open).toBe(0);
      });
    });
  });

  describe('a pause', () => {
    async function playTo(clockFrame, paintedFrame) {
      await picture.play();
      browser.setClock(middleOf(clockFrame) + 0.01);
      browser.paint(paintedFrame);
      browser.video.pause();
    }

    it('brings the clock to the frame of the picture, after a late paint', async () => {
      await playTo(10, 10);
      browser.paint(11);
      expect(picture.frameNumber).toBe(11);
      jest.advanceTimersByTime(99);
      expect(browser.soughtFrames()).toEqual([]);
      jest.advanceTimersByTime(1);
      expect(browser.soughtFrames()).toEqual([11]);
      browser.endSeek();
      browser.paint(11);
      expect(stills).toEqual([11]);
    });

    it('seeks also when the clock is in the frame of the picture: another one can be up without a paint', async () => {
      await playTo(10, 10);
      jest.advanceTimersByTime(100);
      expect(browser.soughtFrames()).toEqual([10]);
      expect(picture.read(10)).toBeUndefined();
      browser.endSeek();
      browser.paint(10);
      expect(stills).toEqual([10]);
    });

    it('starts a seek that was asked for once the last frame has come', async () => {
      await playTo(10, 11);
      picture.goTo(middleOf(10));
      expect(picture.frameNumber).toBe(10);
      expect(browser.soughtFrames()).toEqual([]);
      jest.advanceTimersByTime(100);
      expect(browser.soughtFrames()).toEqual([10]);
    });

    it('keeps the picture when the time of the clock is written back', async () => {
      await playTo(10, 11);
      picture.goTo(picture.timeSeconds);
      expect(picture.frameNumber).toBe(11);
      expect(picture.isSeeking).toBe(false);
    });

    it('starts a waiting seek before it plays again', async () => {
      await playTo(10, 10);
      picture.seek(middleOf(30));
      await picture.play();
      expect(browser.soughtFrames()).toEqual([30]);
    });

    it('does not seek at the end of the video, which would play its last frame again', async () => {
      await picture.play();
      browser.setClock(FRAMES / FPS);
      browser.paint(FRAMES - 1);
      browser.video.ended = true;
      browser.video.pause();
      jest.advanceTimersByTime(100);
      expect(browser.soughtFrames()).toEqual([]);
      expect(stills.map((frame) => Math.min(frame, FRAMES))).toEqual([FRAMES]);
    });
  });

  describe('the pixels of a frame', () => {
    const showFrame = (frameNumber) => {
      picture.seek(middleOf(frameNumber));
      browser.endSeek();
      browser.paint(frameNumber);
    };

    beforeEach(() => {
      getContext.mockReturnValue({
        drawImage: jest.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray(4 * 2 * 4) }),
      });
      showFrame(5);
    });

    it('are read once, and name their frame', () => {
      const pixels = picture.readPixels(5);

      expect(pixels).toHaveLength(4 * 2 * 4);
      expect(pixels.frameNumber).toBe(5);
      expect(pixels.getRange()).toEqual([0, 255]);
      expect(picture.readPixels(5)).toBe(pixels);
    });

    it('stay those of the frame before during a seek, which has none of its own', () => {
      const pixels = picture.readPixels(5);

      picture.seek(middleOf(6));
      expect(picture.readPixels(5)).toBe(pixels);
      expect(picture.readPixels(6)).toHaveLength(0);
      expect(picture.readPixels(6).frameNumber).toBe(-1);
    });

    it('are read again once the picture stood still again, also on the same frame', () => {
      const pixels = picture.readPixels(5);

      showFrame(5);
      expect(picture.readPixels(5)).not.toBe(pixels);
    });

    it('are not kept by a picture that is disposed', () => {
      const pixels = picture.readPixels(5);

      picture.dispose();
      expect(picture.readPixels(5)).not.toBe(pixels);
    });
  });

  it('leaves no callback and no timer behind', async () => {
    const done = jest.fn();

    picture.seek(middleOf(5));
    picture.whenShown().then(done);
    browser.endSeek();
    picture.dispose();
    expect(browser.pendingPaints()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    await Promise.resolve();
    expect(done).toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    browser.paint(5);
    expect(stills).toEqual([]);
  });
});

describe('The time of a seek', () => {
  it.each([24, 25, 29.97, 30, 59.94, 60])(
    'is inside its frame at %d frames per second, with the rounding of a browser and of a file',
    (fps) => {
      for (let frame = 2; frame <= 2000; frame++) {
        // A browser cuts a time to microseconds, WebM rounds to milliseconds.
        const time =
          Math.floor(getSeekTimeSeconds((frame - 1) / fps, fps) * 1e6) / 1e6;
        const start = Math.round((1000 * (frame - 1)) / fps) / 1000;
        const next = Math.round((1000 * frame) / fps) / 1000;

        expect(timeSecondsToFrameNumber(time, fps)).toBe(frame);
        expect(time).toBeGreaterThan(start);
        expect(time).toBeLessThan(next);
      }
    }
  );

  it('keeps a time that is well inside a frame, and the start of the video', () => {
    expect(getSeekTimeSeconds(1.234, 10)).toBeCloseTo(1.234, 12);
    expect(getSeekTimeSeconds(0, 10)).toBe(0);
  });

  it('counts the start of a frame that a browser has cut to that frame', () => {
    expect(timeSecondsToFrameNumber(0.033333, 30)).toBe(2);
    expect(timeSecondsToFrameNumber(1.633333, 30)).toBe(50);
    expect(timeSecondsToFrameNumber(0.0332, 30)).toBe(1);
  });
});
