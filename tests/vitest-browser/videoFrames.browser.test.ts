import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  cache,
  Enums,
  init,
  RenderingEngine,
  utilities,
  type VideoViewport,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import { mouseClick, recordEvents } from './harness';
import {
  drawnMount,
  frameOnScreen,
  GREY_STEPS,
  greyOfFrame,
  registerGreyStepsVideo,
  type GreyStepsVideo,
} from './harness/greyStepsVideo';
import { readScreen } from './harness/screenPixels';

// A real video element, played and sought by the browser. The grey of each
// frame tells which one shows, so the frame number, the events, the image id
// and the values of the tools are compared with the picture itself.

const { Events, ViewportStatus, ViewportType } = Enums;
const {
  annotation: { state },
  cancelActiveManipulations,
  ProbeTool,
  RectangleROITool,
  ToolGroupManager,
  Enums: ToolEnums,
} = tools;
const { CLIP_STOPPED } = tools.utilities.cine.Events;
const { playClip, stopClip } = tools.utilities.cine;

let engine: RenderingEngine;
let video: GreyStepsVideo;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const frameOfId = (imageId: string) => Number(imageId.split('/').pop());

beforeEach(() => {
  init();
  tools.init();
  [ProbeTool, RectangleROITool].forEach((tool) => tools.addTool(tool));
  engine = new RenderingEngine('videos');
});

afterEach(() => {
  engine.getViewports().forEach(({ element }) => {
    stopClip(element as HTMLDivElement);
    cancelActiveManipulations(element as HTMLDivElement);
  });
  engine.destroy();
  tools.destroy();
  video.unregister();
  cache.purgeCache();
  document.body.innerHTML = '';
});

async function openVideo(viewportId = 'pane', options?: { held: boolean }) {
  const element = document.createElement('div');

  element.style.width = '320px';
  element.style.height = '240px';
  document.body.appendChild(element);

  if (viewportId === 'pane') {
    video = registerGreyStepsVideo(options);
  }

  engine.enableElement({ viewportId, type: ViewportType.VIDEO, element });

  const viewport = engine.getViewport(viewportId) as unknown as VideoViewport;

  await viewport.setDisplaySets({ displaySetId: GREY_STEPS.imageId });
  await drawnMount();

  return viewport;
}

function addTools(viewport: VideoViewport) {
  const group =
    ToolGroupManager.getToolGroup('videos') ??
    ToolGroupManager.createToolGroup('videos');

  [ProbeTool, RectangleROITool].forEach(({ toolName }) => {
    group.addTool(toolName);
    group.setToolPassive(toolName);
  });
  group.addViewport(viewport.id, 'videos');

  return group;
}

/** A square of 40 by 40 pixels over a range of frames, without its values. */
function addSquare(viewport: VideoViewport, first: number, last = first) {
  const annotation = {
    annotationUID: utilities.uuidv4(),
    highlighted: false,
    invalidated: false,
    isLocked: false,
    isVisible: true,
    metadata: {
      toolName: RectangleROITool.toolName,
      ...viewport.getViewReference({
        sliceIndex: first - 1,
        rangeEndSliceIndex: last - 1,
      }),
    },
    data: {
      label: '',
      handles: {
        points: [
          [40, 40, 0],
          [80, 40, 0],
          [40, 80, 0],
          [80, 80, 0],
        ],
        activeHandleIndex: null,
        textBox: {
          hasMoved: false,
          worldPosition: [0, 0, 0],
          worldBoundingBox: {},
        },
      },
      cachedStats: {},
    },
  };

  state.addAnnotation(annotation as never, viewport.element);

  return annotation;
}

/** The mean that an annotation stores for each frame, by frame number. */
function storedMeans({ annotationUID }: { annotationUID: string }) {
  const { cachedStats } = state.getAnnotation(annotationUID).data;

  return Object.entries(
    cachedStats as Record<string, { mean?: number | number[] }>
  )
    .filter(([, stats]) => stats.mean !== undefined)
    .map(
      ([targetId, { mean }]) =>
        [frameOfId(targetId), [mean].flat()[0]] as [number, number]
    );
}

function expectMean(mean: number | undefined, frameNumber: number) {
  expect(Math.abs(mean - greyOfFrame(frameNumber))).toBeLessThanOrEqual(1);
}

/** What a viewport says about its frame, against the picture. */
function expectOneFrame(
  viewport: VideoViewport,
  events: ReturnType<typeof recordEvents>
) {
  const frameNumber = frameOnScreen(viewport.element);
  const shown = events.events
    .filter(({ type }) => type === Events.NEW_IMAGE)
    .map(({ detail }) => (detail as { sliceIndex: number }).sliceIndex + 1);

  expect({
    number: viewport.getFrameNumber(),
    id: frameOfId(viewport.getCurrentImageId()),
    reference: viewport.getViewReference().sliceIndex + 1,
    ...(shown.length ? { event: shown[shown.length - 1] } : {}),
  }).toEqual({
    number: frameNumber,
    id: frameNumber,
    reference: frameNumber,
    ...(shown.length ? { event: frameNumber } : {}),
  });

  return frameNumber;
}

/**
 * The frame that a video shows for good after a pause. A last frame can come
 * after the pause, on a busy machine late, and the clock then follows it. So
 * two looks have to agree that are further apart than the viewport waits for
 * such a frame.
 */
const stoppedFrame = (
  viewport: VideoViewport,
  events: ReturnType<typeof recordEvents>
) =>
  vi.waitFor(
    async () => {
      const frameNumber = expectOneFrame(viewport, events);

      await wait(150);
      expect(expectOneFrame(viewport, events)).toBe(frameNumber);

      return frameNumber;
    },
    { timeout: 5000 }
  );

describe('a paused video', () => {
  test('shows each frame that it is sent to', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    for (let frame = GREY_STEPS.frames; frame >= 1; frame--) {
      await viewport.setFrameNumber(frame);
      expect(expectOneFrame(viewport, events)).toBe(frame);
    }

    expect(events.count(Events.NEW_IMAGE)).toBe(GREY_STEPS.frames);
  });

  test('shows the frame that it is sent to right after it opens', async () => {
    const { element } = await openVideo();

    // Chrome lost about every second of these pictures on the screen, and said
    // that it had painted them.
    for (let frame = 10; frame < 50; frame += 4) {
      engine.disableElement('pane');
      engine.enableElement({
        viewportId: 'pane',
        type: ViewportType.VIDEO,
        element,
      });

      const viewport = engine.getViewport('pane') as unknown as VideoViewport;

      await viewport.setDisplaySets({ displaySetId: GREY_STEPS.imageId });
      await viewport.setFrameNumber(frame);
      await wait(60);

      const [grey] = (await readScreen(element))(160, 120);

      expect(Math.abs(grey - greyOfFrame(frame))).toBeLessThanOrEqual(2);
    }
  });

  test('shows the frame of a time at the edge of a frame', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    for (const frame of [2, 3, 6, 9, 30, 59]) {
      await viewport.seek((frame - 1) / GREY_STEPS.fps);
      expect(expectOneFrame(viewport, events)).toBe(frame);
    }
  });

  test('goes one frame for each scroll, however fast they come', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    await viewport.setFrameNumber(10);

    for (const gap of [0, 4, 16]) {
      const start = viewport.getFrameNumber();

      for (let step = 1; step <= 5; step++) {
        utilities.scroll(viewport as never, { delta: 1 });
        expect(viewport.getFrameNumber()).toBe(start + step);
        await wait(gap);
      }

      await viewport.setFrameNumber(viewport.getFrameNumber());
      expect(expectOneFrame(viewport, events)).toBe(start + 5);
    }
  });

  test('takes a drawing on the frame that shows, right after a scroll', async () => {
    const viewport = await openVideo();
    const group = addTools(viewport);

    group.setToolActive(ProbeTool.toolName, {
      bindings: [{ mouseButton: ToolEnums.MouseBindings.Primary }],
    });
    await viewport.setFrameNumber(20);
    mouseClick(viewport.element, [160, 120]);
    await expect.poll(() => state.getAllAnnotations().length).toBe(1);

    const [probe] = state.getAllAnnotations();

    expect(frameOfId(probe.metadata.referencedImageId)).toBe(20);
    await expect
      .poll(() => {
        const [stats] = Object.values(probe.data.cachedStats) as {
          value?: number[];
        }[];

        return Math.abs((stats?.value?.[0] ?? 0) - greyOfFrame(20)) <= 1;
      })
      .toBe(true);
  });
});

describe('while the browser loads a frame', () => {
  test('the viewport describes the frame on display, and the values wait for the pixels', async () => {
    const viewport = await openVideo('pane', { held: true });
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    addTools(viewport);
    await viewport.setFrameNumber(5);

    const before = addSquare(viewport, 5);
    const after = addSquare(viewport, 40);

    viewport.render();
    await expect.poll(() => storedMeans(before).length).toBe(1);
    events.clear();

    const shown = viewport.setFrameNumber(40);

    // Longer than any seek of a loaded frame, with draws in between.
    for (let draw = 0; draw < 5; draw++) {
      viewport.render();
      await wait(60);
    }

    expect(viewport.getFrameNumber()).toBe(40);
    expect(viewport.getCurrentImageIdIndex()).toBe(39);
    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);

    // Not from a canvas, which gets nothing of a loading video in Safari.
    const [grey] = (await readScreen(viewport.element))(10, 10);

    expect(Math.abs(grey - greyOfFrame(5))).toBeLessThanOrEqual(1);
    expect(frameOfId(viewport.getCurrentImageId())).toBe(5);
    expect(viewport.getViewReference().sliceIndex).toBe(4);
    expect(viewport.isReferenceViewable(before.metadata as never)).toBe(true);
    expect(viewport.isReferenceViewable(after.metadata as never)).toBe(false);
    expect(events.count(Events.NEW_IMAGE)).toBe(0);
    expect(storedMeans(after)).toEqual([]);

    // The user marks the frame that they see, and work on it ends when another
    // one shows.
    tools.utilities.AnnotationMultiSlice.setEndRange(viewport, before);
    expect(before.metadata.sliceIndex).toBe(4);
    expect(before.metadata.multiSliceReference).toBeUndefined();

    const isCurrent = tools.utilities.captureRevision(
      { annotationUID: before.annotationUID },
      viewport as never
    );

    expect(isCurrent()).toBe(true);

    video.release();
    await shown;

    expect(expectOneFrame(viewport, events)).toBe(40);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    expect(isCurrent()).toBe(false);
    await expect.poll(() => storedMeans(after).length).toBe(1);
    expectMean(storedMeans(after)[0][1], 40);
    expectMean(storedMeans(before)[0][1], 5);
  });

  test('an annotation on a frame whose pixels cannot be read is measured when they can', async () => {
    const viewport = await openVideo('pane', { held: true });

    addTools(viewport);
    await viewport.setFrameNumber(5);

    const shown = viewport.setFrameNumber(40);
    const square = addSquare(viewport, 5);

    for (let draw = 0; draw < 3; draw++) {
      viewport.render();
      await wait(60);
    }

    // It shows on frame 5, without a value, and not with that of no pixels.
    expect(
      viewport.element.querySelectorAll('.svg-layer rect').length
    ).toBeGreaterThan(0);
    expect(storedMeans(square)).toEqual([]);

    video.release();
    await shown;
    await viewport.setFrameNumber(5);
    await expect.poll(() => storedMeans(square).length).toBe(1);
    expectMean(storedMeans(square)[0][1], 5);
  });

  test('a frame that cannot be decoded ends the wait, and the frame before stays', async () => {
    const viewport = await openVideo('pane', { held: true });
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    addTools(viewport);
    await viewport.setFrameNumber(5);
    events.clear();

    const [before, after] = [5, 40].map((at) => addSquare(viewport, at));
    const shown = viewport.setFrameNumber(40);

    expect(viewport.viewportStatus).toBe(ViewportStatus.LOADING);
    video.fail();
    await expect(shown).rejects.toThrow(/MEDIA_ERR_DECODE/);
    // The later ones too, and nobody has to wait for them.
    void viewport.setFrameNumber(42);
    await expect(viewport.setFrameNumber(41)).rejects.toThrow(
      /MEDIA_ERR_DECODE/
    );
    viewport.render();
    await wait(200);

    expect(viewport.viewportStatus).toBe(ViewportStatus.LOAD_FAILED);
    expect(viewport.getFrameNumber()).toBe(41);
    expect(frameOfId(viewport.getCurrentImageId())).toBe(5);
    expect(events.count(Events.NEW_IMAGE)).toBe(0);
    expect(storedMeans(after)).toEqual([]);
    storedMeans(before).forEach(([, mean]) => expectMean(mean, 5));

    // A new mount shows the frames again.
    video.unregister();
    video = registerGreyStepsVideo();
    await viewport.setDisplaySets({ displaySetId: GREY_STEPS.imageId });
    await viewport.setFrameNumber(40);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    expect(expectOneFrame(viewport, events)).toBe(40);
  });

  test('the newest of several requests wins', async () => {
    const viewport = await openVideo('pane', { held: true });
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    [40, 50, 30, 45].forEach((frame) => viewport.setFrameNumber(frame));
    expect(viewport.getFrameNumber()).toBe(45);
    await wait(100);
    video.release();
    await viewport.setFrameNumber(45);
    expect(expectOneFrame(viewport, events)).toBe(45);
  });
});

describe('a video that plays', () => {
  test('stops with its number, its events and its picture on one frame', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    for (let pause = 0; pause < 12; pause++) {
      await viewport.play();
      await wait(90 + 11 * pause);
      viewport.pause();
      await stoppedFrame(viewport, events);
      expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
    }
  });

  test('goes on from the frame that it stopped on', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    for (const delta of [1, -1, 3, -2]) {
      await viewport.setFrameNumber(20);
      await viewport.play();
      await wait(120);
      viewport.pause();

      const stopped = viewport.getFrameNumber();

      viewport.scroll(delta);
      expect(viewport.getFrameNumber()).toBe(stopped + delta);
      await viewport.setFrameNumber(stopped + delta);
      expect(expectOneFrame(viewport, events)).toBe(stopped + delta);
    }
  });

  test('stores for each frame the values of that frame', async () => {
    const viewport = await openVideo();

    addTools(viewport);

    const square = addSquare(viewport, 1, GREY_STEPS.frames);

    await viewport.play();
    await wait(4200);
    // A busy browser skips frames, and shows them in a later round.
    await expect
      .poll(() => storedMeans(square).length, { timeout: 15000 })
      .toBeGreaterThan(GREY_STEPS.frames / 2);
    viewport.pause();
    await wait(200);

    const means = storedMeans(square);

    expect(means.length).toBeGreaterThan(GREY_STEPS.frames / 2);
    expect(
      means.filter(([frame, mean]) => Math.abs(mean - greyOfFrame(frame)) > 1)
    ).toEqual([]);
  });

  test('ends on its last frame without loop, and starts again', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [Events.NEW_IMAGE]);

    viewport.setDisplaySetAppearance(GREY_STEPS.imageId, { loop: false });
    await viewport.setFrameNumber(50);
    await viewport.play();
    await expect
      .poll(() => viewport.isPlaying(), { timeout: 5000 })
      .toBe(false);
    await wait(200);
    expect(expectOneFrame(viewport, events)).toBe(GREY_STEPS.frames);
    await viewport.play();
    await wait(200);
    viewport.pause();
    await wait(200);
    expect(expectOneFrame(viewport, events)).toBeLessThan(30);
  });
});

test('each of two panes measures the frame that it shows', async () => {
  const first = await openVideo();
  const second = await openVideo('second');

  addTools(first);
  addTools(second);
  await first.setFrameNumber(10);
  await second.setFrameNumber(50);

  const square = addSquare(second, 1, GREY_STEPS.frames);

  first.render();
  second.render();
  await expect.poll(() => storedMeans(square).length).toBe(2);
  storedMeans(square).forEach(([frame, mean]) => expectMean(mean, frame));
  expect(
    storedMeans(square)
      .map(([frame]) => frame)
      .sort((a, b) => a - b)
  ).toEqual([10, 50]);
});

test('a window makes a video darker and brighter as on an image', async () => {
  const viewport = await openVideo();

  await viewport.setFrameNumber(20);

  const grey = greyOfFrame(20);
  const at = async (voiRange: { lower: number; upper: number }) => {
    viewport.setDisplaySetAppearance(GREY_STEPS.imageId, { voiRange });
    await wait(60);

    return (await readScreen(viewport.element))(160, 120)[0];
  };
  const expected = (lower: number, upper: number) =>
    Math.min(Math.max((255 * (grey - lower)) / (upper - lower), 0), 255);

  for (const [lower, upper] of [
    [0, 255],
    [50, 200],
    [90, 110],
    [120, 200],
    [20, 90],
  ]) {
    // One level of the source is several levels in a narrow window.
    expect(
      Math.abs((await at({ lower, upper })) - expected(lower, upper))
    ).toBeLessThanOrEqual(2 + 255 / (upper - lower));
  }
});

describe('a clip of a video', () => {
  /** The frames that come to the screen while a clip plays. */
  async function playedFrames(
    viewport: VideoViewport,
    options: Parameters<typeof playClip>[1],
    ms: number
  ) {
    const frames: number[] = [];
    const onNewImage = () => frames.push(frameOnScreen(viewport.element));

    viewport.element.addEventListener(Events.NEW_IMAGE, onNewImage);
    playClip(viewport.element as HTMLDivElement, options);
    await wait(ms);
    stopClip(viewport.element as HTMLDivElement);
    await wait(200);
    viewport.element.removeEventListener(Events.NEW_IMAGE, onNewImage);

    return frames;
  }

  const steps = (frames: number[]) =>
    frames.slice(1).map((frame, index) => frame - frames[index]);

  test.each([
    ['reverse', { framesPerSecond: 15, reverse: true }],
    ['a negative rate', { framesPerSecond: -15 }],
  ])('plays backwards with %s, and shows its frames', async (_, options) => {
    const viewport = await openVideo();

    await viewport.setFrameNumber(40);

    const frames = await playedFrames(viewport, options, 1000);

    expect(frames[0]).toBe(39);
    expect(new Set(steps(frames))).toEqual(new Set([-1]));
    expect(frames.length).toBeGreaterThan(7);
  });

  test('stops at the first frame when it plays backwards without loop', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [CLIP_STOPPED]);

    await viewport.setFrameNumber(5);
    await playedFrames(
      viewport,
      { framesPerSecond: 20, reverse: true, loop: false },
      900
    );
    expect(frameOnScreen(viewport.element)).toBe(1);
    expect(events.count(CLIP_STOPPED)).toBe(1);
  });

  test('takes the loop of a later call, and plays on without one', async () => {
    const viewport = await openVideo();
    const events = recordEvents(viewport.element, [CLIP_STOPPED]);

    await viewport.setFrameNumber(45);
    await playedFrames(viewport, { framesPerSecond: 30 }, 1000);
    expect(events.count(CLIP_STOPPED)).toBe(0);
    expect(viewport.getFrameNumber()).toBeLessThan(40);

    await viewport.setFrameNumber(45);
    playClip(viewport.element as HTMLDivElement, { loop: false });
    await expect
      .poll(() => events.count(CLIP_STOPPED), { timeout: 5000 })
      .toBe(1);
    await wait(200);
    expect(frameOnScreen(viewport.element)).toBe(GREY_STEPS.frames);
  });

  test('keeps the rate of the last call that gave one', async () => {
    const viewport = await openVideo();
    const rate = () =>
      (viewport.element.querySelector('video') as HTMLVideoElement)
        .playbackRate;
    const play = (options: Parameters<typeof playClip>[1]) =>
      playClip(viewport.element as HTMLDivElement, options);

    play({});
    expect(rate()).toBe(1);
    play({ framesPerSecond: 60 });
    expect(rate()).toBe(2);
    stopClip(viewport.element as HTMLDivElement);
    play({ loop: true });
    expect(rate()).toBe(2);
  });
});
