jest.mock('@cornerstonejs/core', () => {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  return {
    Enums: {
      Events: { DISPLAY_SETS_CHANGED: 'displaySetsChanged' },
      ViewportStatus: { RENDERED: 'rendered' },
    },
    cache: {
      getVolume: jest.fn(),
    },
    getEnabledElement: jest.fn(),
    utilities: {
      ...jest.requireActual(
        '../../../../core/src/utilities/viewportCapabilities'
      ),
      logger: { toolsLog: { getLogger: jest.fn(() => logger) } },
      scroll: jest.fn(),
      triggerEvent: jest.fn(),
    },
  };
});

import { cache, getEnabledElement, utilities } from '@cornerstonejs/core';
import { playClip, stopClip } from './playClip';
import CINE_EVENTS from './events';

const getVolumeMock = cache.getVolume as jest.Mock;
const getEnabledElementMock = getEnabledElement as jest.Mock;
const scrollMock = utilities.scroll as jest.Mock;

/**
 * A 4D volume of the cache with `numDimensionGroups` dimension groups.
 */
function makeDynamicVolume(volumeId: string, numDimensionGroups = 5) {
  return {
    volumeId,
    numDimensionGroups,
    dimensionGroupNumber: 1,
    isDynamicVolume: () => true,
    scroll: jest.fn(),
  };
}

/**
 * A 3D volume of the cache.
 */
function makeStaticVolume(volumeId: string) {
  return {
    volumeId,
    isDynamicVolume: () => false,
  };
}

/**
 * A next viewport (`PlanarViewport` or its legacy adapter) with a source
 * volume. The legacy adapter also has `getAllVolumeIds`.
 */
function makeViewport(options: {
  id: string;
  volumeId?: string;
  mode?: string;
  legacyAdapter?: boolean;
}) {
  const viewport = {
    id: options.id,
    element: document.createElement('div'),
    setDisplaySets: jest.fn(),
    setDisplaySetAppearance: jest.fn(),
    setViewState: jest.fn(),
    getCurrentMode: jest.fn(() => options.mode ?? 'volume'),
    getVolumeId: jest.fn(() => options.volumeId),
    getNumberOfSlices: jest.fn(() => 20),
    getSliceIndex: jest.fn(() => 3),
    viewportStatus: 'rendered',
  } as Record<string, unknown>;

  if (options.legacyAdapter) {
    viewport.getAllVolumeIds = jest.fn(() =>
      options.volumeId ? [options.volumeId] : []
    );
  }

  return viewport;
}

function mountViewport(viewport: Record<string, unknown>) {
  getEnabledElementMock.mockImplementation((element) =>
    element === viewport.element
      ? { viewport, viewportId: viewport.id }
      : undefined
  );

  return viewport.element as HTMLDivElement;
}

function registerVolumes(...volumes: Array<{ volumeId: string }>) {
  const volumesById = new Map(
    volumes.map((volume) => [volume.volumeId, volume])
  );

  getVolumeMock.mockImplementation((volumeId) => volumesById.get(volumeId));
}

describe('playClip on next viewports', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  it('lets the video stream play at the requested rate and pauses it on stop', () => {
    const pane = {
      ...makeViewport({ id: 'video', mode: 'video' }),
      getFrameRate: () => 8,
      getSourceDisplaySetId: () => 'source',
      play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(),
      setPlaybackRate: jest.fn(),
      isPlaying: () => true,
    };
    const element = mountViewport(pane);
    playClip(element, { framesPerSecond: 16 });
    jest.advanceTimersByTime(500);
    expect(pane.setPlaybackRate).toHaveBeenCalledWith(2);
    expect(pane.play).toHaveBeenCalledTimes(1);
    expect(scrollMock).not.toHaveBeenCalled();
    stopClip(element);
    expect(pane.pause).toHaveBeenCalledTimes(1);
  });

  it('releases native playback on a media pause and can restart on the same pane', () => {
    const pane = {
      ...makeViewport({ id: 'video', mode: 'video' }),
      getFrameRate: () => 8,
      getSourceDisplaySetId: () => 'source',
      play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(),
      setPlaybackRate: jest.fn(),
      isPlaying: jest.fn(() => false),
    };
    const element = mountViewport(pane);
    playClip(element, {});
    expect(pane.setPlaybackRate).toHaveBeenCalledWith(1);
    element.dispatchEvent(new Event('pause'));
    expect(utilities.triggerEvent).toHaveBeenLastCalledWith(
      element,
      CINE_EVENTS.CLIP_STOPPED,
      { element }
    );
    expect(pane.pause).not.toHaveBeenCalled();
    pane.isPlaying.mockReturnValue(true);
    playClip(element, {});
    expect(pane.pause).not.toHaveBeenCalled();
    stopClip(element);
    expect(pane.pause).toHaveBeenCalledTimes(1);
  });

  describe('the options of repeated calls', () => {
    const stopped = () =>
      (utilities.triggerEvent as jest.Mock).mock.calls.filter(
        ([, type]) => type === CINE_EVENTS.CLIP_STOPPED
      ).length;

    /** A stack of ten images on image 5, and the images that a clip shows. */
    function mountStack() {
      let index = 5;
      const shown: number[] = [];
      const element = mountViewport({
        ...makeViewport({ id: 'stack', mode: 'stack' }),
        getNumberOfSlices: () => 10,
        getSliceIndex: () => index,
      });

      scrollMock.mockImplementation((_viewport, { delta }) => {
        index += delta;
        shown.push(index);
      });

      return {
        element,
        play: (options, ms: number) => {
          shown.length = 0;
          playClip(element, options);
          jest.advanceTimersByTime(ms);

          return [...shown];
        },
      };
    }

    afterEach(() => scrollMock.mockReset());

    it.each([
      [{ framesPerSecond: 25, reverse: true }, [4, 3, 2, 1, 0, 9]],
      [{ reverse: true, framesPerSecond: 25, loop: false }, [4, 3, 2, 1, 0]],
      [
        { framesPerSecond: 25, reverse: true, bounce: true },
        [4, 3, 2, 1, 0, 1],
      ],
      [{ framesPerSecond: -25 }, [4, 3, 2, 1, 0, 9]],
      [{ framesPerSecond: -25, reverse: false }, [4, 3, 2, 1, 0, 9]],
      [{ framesPerSecond: -25, reverse: true }, [4, 3, 2, 1, 0, 9]],
      [{ framesPerSecond: 25, reverse: false }, [6, 7, 8, 9, 0, 1]],
      [{ framesPerSecond: 25 }, [6, 7, 8, 9, 0, 1]],
    ])('plays %j from image 5 as %j', (options, expected) => {
      const { element, play } = mountStack();

      expect(play(options, 6 * 40)).toEqual(expected);
      stopClip(element);
    });

    it('takes the loop of a later call, also after a stop', () => {
      const { element, play } = mountStack();

      play({ framesPerSecond: 25 }, 40);
      stopClip(element);
      expect(play({ loop: false }, 400)).toEqual([7, 8, 9]);
      expect(stopped()).toBe(1);
      expect(play({ loop: true }, 80)).toEqual([0, 1]);
      expect(stopped()).toBe(1);
      stopClip(element);
    });

    it('keeps what a later call leaves out', () => {
      const { element, play } = mountStack();

      expect(play({ framesPerSecond: 25, reverse: true }, 80)).toEqual([4, 3]);
      expect(play({ framesPerSecond: 50 }, 80)).toEqual([2, 1, 0, 9]);
      stopClip(element);
      expect(play({}, 40)).toEqual([8, 7]);
      expect(play({ reverse: false }, 40)).toEqual([8, 9]);
      stopClip(element);
    });

    it('goes back to forward with a positive rate or with reverse off', () => {
      const { element, play } = mountStack();

      expect(play({ framesPerSecond: -25 }, 40)).toEqual([4]);
      expect(play({ framesPerSecond: 25 }, 40)).toEqual([5]);
      expect(play({ framesPerSecond: -25 }, 40)).toEqual([4]);
      expect(play({ loop: false }, 40)).toEqual([3]);
      expect(play({ reverse: false }, 40)).toEqual([4]);
      stopClip(element);
    });

    it('starts each call in the direction of its options, after a bounce too', () => {
      const { element, play } = mountStack();

      play({ framesPerSecond: 25, bounce: true }, 6 * 40);
      expect(play({ bounce: false }, 40)).toEqual([8]);
      stopClip(element);
    });

    it('takes the frame times of a later call, and a rate in place of them', () => {
      const { element, play } = mountStack();
      const everyTenth = Array(10).fill(100);

      expect(play({ framesPerSecond: 50 }, 40)).toEqual([6, 7]);
      expect(
        play({ frameTimeVector: [0, 100, 300, ...everyTenth.slice(3)] }, 250)
          .length
      ).toBeLessThan(4);
      expect(play({ framesPerSecond: 50 }, 40)).toHaveLength(2);
      stopClip(element);
    });

    describe('with a frame time vector', () => {
      /** The images that a clip shows from image 5 on, with the time of each. */
      function playTimed(options, ms: number) {
        let index = 5;
        const shown: [number, number][] = [];
        const element = mountViewport({
          ...makeViewport({ id: 'stack', mode: 'stack' }),
          getNumberOfSlices: () => 10,
          getSliceIndex: () => index,
        });
        const start = Date.now();

        scrollMock.mockImplementation((_viewport, { delta }) => {
          index += delta;
          shown.push([index, Date.now() - start]);
        });
        playClip(element, options);
        jest.advanceTimersByTime(ms);
        stopClip(element);

        return shown;
      }

      const uniform = [0, ...Array(9).fill(200)];
      // Image 6 comes 100 ms after image 5, image 7 comes 300 ms after 6, ...
      const varying = [0, 50, 50, 50, 50, 50, 100, 300, 200, 400];

      it('plays a uniform vector at its own rate', () => {
        expect(playTimed({ frameTimeVector: uniform }, 700)).toEqual([
          [6, 200],
          [7, 400],
          [8, 600],
        ]);
      });

      it('applies the speed to a uniform vector', () => {
        expect(
          playTimed(
            { frameTimeVector: uniform, frameTimeVectorSpeedMultiplier: 2 },
            350
          )
        ).toEqual([
          [6, 100],
          [7, 200],
          [8, 300],
        ]);
      });

      it('holds each image for the time until the next one', () => {
        expect(playTimed({ frameTimeVector: varying }, 1000)).toEqual([
          [6, 100],
          [7, 400],
          [8, 600],
          [9, 1000],
        ]);
      });

      it('holds each image for the same time in reverse', () => {
        expect(
          playTimed({ frameTimeVector: varying, reverse: true }, 200)
        ).toEqual([
          [4, 100],
          [3, 150],
          [2, 200],
        ]);
      });

      it('stops after the last image without loop', () => {
        expect(
          playTimed({ frameTimeVector: varying, loop: false }, 5000).at(-1)
        ).toEqual([9, 1000]);
        expect(stopped()).toBe(1);
        expect(jest.getTimerCount()).toBe(0);
      });

      it('runs one timer after a restart during a scroll', () => {
        let index = 5;
        const shown: [number, number][] = [];
        const element = mountViewport({
          ...makeViewport({ id: 'stack', mode: 'stack' }),
          getNumberOfSlices: () => 10,
          getSliceIndex: () => index,
        });
        const start = Date.now();

        scrollMock.mockImplementation((_viewport, { delta }) => {
          index += delta;
          shown.push([index, Date.now() - start]);
          if (index === 6) {
            playClip(element, { frameTimeVector: varying });
          }
        });
        playClip(element, { frameTimeVector: varying });
        jest.advanceTimersByTime(1000);

        expect(shown).toEqual([
          [6, 100],
          [7, 400],
          [8, 600],
          [9, 1000],
        ]);
        expect(jest.getTimerCount()).toBe(1);
        stopClip(element);
        expect(jest.getTimerCount()).toBe(0);
      });

      it('takes framesPerSecond in place of the vector', () => {
        expect(
          playTimed({ frameTimeVector: uniform, framesPerSecond: 20 }, 100)
        ).toEqual([
          [6, 50],
          [7, 100],
        ]);
      });
    });

    it('keeps dynamicCineEnabled and waitForRendered', () => {
      const volume = makeDynamicVolume('dynamic-volume');
      const viewport = makeViewport({
        id: 'dynamic',
        volumeId: 'dynamic-volume',
      });
      const element = mountViewport(viewport);

      registerVolumes(volume);
      viewport.viewportStatus = 'loading';
      playClip(element, {
        framesPerSecond: 10,
        dynamicCineEnabled: false,
        waitForRendered: 1,
      });
      stopClip(element);
      playClip(element, { loop: false });
      jest.advanceTimersByTime(300);
      expect(volume.scroll).not.toHaveBeenCalled();
      expect(scrollMock).toHaveBeenCalledTimes(1);
      stopClip(element);
    });

    it('plays a video backwards at its own rate until a call gives one', () => {
      let index = 30;
      const pane = {
        ...makeViewport({ id: 'video', mode: 'video' }),
        getFrameRate: () => 8,
        getSliceIndex: () => index,
        getNumberOfSlices: () => 60,
        play: jest.fn(),
      };
      const element = mountViewport(pane);

      scrollMock.mockImplementation((_viewport, { delta }) => (index += delta));
      playClip(element, { reverse: true });
      jest.advanceTimersByTime(1000);
      expect(index).toBe(22);
      playClip(element, { framesPerSecond: 20 });
      jest.advanceTimersByTime(500);
      expect(index).toBe(12);
      expect(pane.play).not.toHaveBeenCalled();
      stopClip(element);
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('plays, loops and stops panes independently even across engines with the same viewport ID', () => {
    const volume = makeDynamicVolume('shared', 20);
    registerVolumes(volume);
    const panes = [10, 20, undefined].map((group, index) => {
      const pane = makeViewport({
        id: 'same',
        volumeId: 'shared',
        mode: index === 1 ? 'volume3d' : 'volume',
      });
      return {
        ...pane,
        element: pane.element as HTMLDivElement,
        renderingEngineId: 'engine-' + index,
        getViewState: () => ({ dimensionGroupNumber: group }),
        setViewState: ({ dimensionGroupNumber }) => {
          group = dimensionGroupNumber;
        },
      };
    });
    getEnabledElementMock.mockImplementation((element) => {
      const viewport = panes.find((pane) => pane.element === element);
      if (viewport) return { viewport, viewportId: 'same' };
    });
    for (const pane of panes) playClip(pane.element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    expect(
      panes.map((pane) => pane.getViewState().dimensionGroupNumber)
    ).toEqual([11, 1, undefined]);
    expect(volume.scroll).toHaveBeenCalledTimes(1);
    stopClip(panes[0].element);
    jest.advanceTimersByTime(100);
    expect(
      panes.map((pane) => pane.getViewState().dimensionGroupNumber)
    ).toEqual([11, 2, undefined]);
    expect(volume.scroll).toHaveBeenCalledTimes(2);
    stopClip(panes[1].element);
    stopClip(panes[2].element);
  });

  it('uses the dynamic layer of a CT/PET fusion and stops if the pane is replaced', () => {
    const volume = makeDynamicVolume('pt');
    registerVolumes(makeStaticVolume('ct'), volume);
    const viewport = makeViewport({ id: 'fusion', volumeId: 'ct' });
    viewport.getVolumeIds = () => ['ct', 'pt'];
    const element = mountViewport(viewport);
    playClip(element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    expect(volume.scroll).toHaveBeenCalledTimes(1);
    getEnabledElementMock.mockReturnValue({
      viewport: { ...viewport },
      viewportId: 'fusion',
    });
    jest.advanceTimersByTime(200);
    expect(volume.scroll).toHaveBeenCalledTimes(1);
    expect(scrollMock).not.toHaveBeenCalled();
    stopClip(element);
  });

  it('plays the dimension groups of a 4D volume on a PlanarViewport', () => {
    const volume = makeDynamicVolume('dynamic-volume');
    const viewport = makeViewport({
      id: 'planar',
      volumeId: 'dynamic-volume',
    });
    const element = mountViewport(viewport);

    registerVolumes(volume);
    playClip(element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    stopClip(element);

    expect(volume.scroll).toHaveBeenCalledWith(1);
    expect(scrollMock).not.toHaveBeenCalled();
  });

  it('plays the dimension groups of a 4D volume on a legacy adapter viewport', () => {
    const volume = makeDynamicVolume('dynamic-volume');
    const viewport = makeViewport({
      id: 'adapter',
      volumeId: 'dynamic-volume',
      legacyAdapter: true,
    });
    const element = mountViewport(viewport);

    registerVolumes(volume);
    playClip(element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    stopClip(element);

    expect(volume.scroll).toHaveBeenCalledWith(1);
    expect(scrollMock).not.toHaveBeenCalled();
  });

  it('starts again at the first dimension group after the last one', () => {
    const volume = makeDynamicVolume('dynamic-volume', 3);
    const viewport = makeViewport({
      id: 'planar-loop',
      volumeId: 'dynamic-volume',
    });
    const element = mountViewport(viewport);

    volume.dimensionGroupNumber = 3;
    registerVolumes(volume);
    playClip(element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    stopClip(element);

    expect(volume.scroll).toHaveBeenCalledWith(-2);
  });

  it('scrolls slices of a 4D volume when 4D cine is off', () => {
    const volume = makeDynamicVolume('dynamic-volume');
    const viewport = makeViewport({
      id: 'planar-3d-cine',
      volumeId: 'dynamic-volume',
    });
    const element = mountViewport(viewport);

    registerVolumes(volume);
    playClip(element, { framesPerSecond: 10, dynamicCineEnabled: false });
    jest.advanceTimersByTime(100);
    stopClip(element);

    expect(volume.scroll).not.toHaveBeenCalled();
    expect(scrollMock).toHaveBeenCalledWith(viewport, {
      delta: 1,
      debounceLoading: true,
    });
  });

  it('scrolls slices of a 3D volume', () => {
    const viewport = makeViewport({
      id: 'planar-static',
      volumeId: 'static-volume',
    });
    const element = mountViewport(viewport);

    registerVolumes(makeStaticVolume('static-volume'));
    playClip(element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    stopClip(element);

    expect(scrollMock).toHaveBeenCalledWith(viewport, {
      delta: 1,
      debounceLoading: true,
    });
  });

  it('scrolls images of a next viewport in stack mode', () => {
    const volume = makeDynamicVolume('dynamic-volume');
    const viewport = makeViewport({
      id: 'planar-stack',
      volumeId: 'dynamic-volume',
      mode: 'stack',
    });
    const element = mountViewport(viewport);

    registerVolumes(volume);
    playClip(element, { framesPerSecond: 10 });
    jest.advanceTimersByTime(100);
    stopClip(element);

    expect(volume.scroll).not.toHaveBeenCalled();
    expect(scrollMock).toHaveBeenCalled();
  });

  it('plays a next viewport that has no getNumberOfSlices as one step, and does not throw', () => {
    const viewport = makeViewport({ id: 'ecg', mode: 'ecg' });

    delete viewport.getNumberOfSlices;
    viewport.getSliceIndex = jest.fn(() => 0);

    const element = mountViewport(viewport);

    expect(() => {
      playClip(element, { framesPerSecond: 10, loop: true });
      jest.advanceTimersByTime(300);
      stopClip(element);
    }).not.toThrow();
    expect(scrollMock).not.toHaveBeenCalled();
  });
});
