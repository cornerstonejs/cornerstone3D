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
