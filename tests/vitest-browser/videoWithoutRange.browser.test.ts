import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  Enums,
  init,
  RenderingEngine,
  type VideoViewport,
} from '@cornerstonejs/core';
import {
  drawnMount,
  frameOnScreen,
  GREY_STEPS,
  registerGreyStepsVideo,
  serveGreyStepsWithoutRange,
  type GreyStepsVideo,
} from './harness/greyStepsVideo';

// A server that ignores HTTP Range requests sends the whole file for each one.
// Chromium then can seek to no time but 0, and goes there for every other one.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let engine: RenderingEngine;
let video: GreyStepsVideo;

beforeEach(() => {
  init();
  engine = new RenderingEngine('videos');
});

afterEach(() => {
  engine.destroy();
  video.unregister();
  cache.purgeCache();
  document.body.innerHTML = '';
});

async function openVideo(servedUrl?: string) {
  const element = document.createElement('div');

  element.style.width = '320px';
  element.style.height = '240px';
  document.body.appendChild(element);
  video = registerGreyStepsVideo({ servedUrl });
  engine.enableElement({
    viewportId: 'pane',
    type: Enums.ViewportType.VIDEO,
    element,
  });

  const viewport = engine.getViewport('pane') as unknown as VideoViewport;

  await viewport.setDisplaySets({ displaySetId: GREY_STEPS.imageId });
  await drawnMount();

  return viewport;
}

const outcomeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: Error) => error.message
  );

/** Plays a while and pauses, and gives the frame where the picture stands. */
async function playAndPause(viewport: VideoViewport, ms: number) {
  await viewport.play();
  await wait(ms);
  viewport.pause();
  // The last frame of playback can come some milliseconds later.
  await wait(500);

  return frameOnScreen(viewport.element);
}

/** The frame that the viewport names in each way. */
const namedFrames = (viewport: VideoViewport) => [
  viewport.getFrameNumber(),
  viewport.getCurrentImageIdIndex() + 1,
  Number(viewport.getCurrentImageId().split('/').pop()),
];

describe('a video from a server without Range support', () => {
  test('stays on the frame where it is paused, and names it', async () => {
    const viewport = await openVideo(await serveGreyStepsWithoutRange());

    for (const ms of [300, 500, 400]) {
      const shown = await playAndPause(viewport, ms);

      expect(shown).toBeGreaterThan(1);
      expect(namedFrames(viewport)).toEqual([shown, shown, shown]);
    }
  });

  test('keeps its frame and rejects when it is asked for one that it cannot go to', async () => {
    const viewport = await openVideo(await serveGreyStepsWithoutRange());
    const shown = await playAndPause(viewport, 300);
    const target = shown + 20;

    const outcome = await outcomeOf(viewport.setFrameNumber(target));

    // WebKit can seek a file that it has loaded as a whole.
    if (outcome === 'resolved') {
      expect(frameOnScreen(viewport.element)).toBe(target);
      return;
    }

    expect(outcome).toContain('HTTP Range');
    expect(await outcomeOf(viewport.seek((target - 0.5) / 30))).toBe(outcome);
    await viewport.scroll(3);
    await wait(200);

    expect(frameOnScreen(viewport.element)).toBe(shown);
    expect(namedFrames(viewport)).toEqual([shown, shown, shown]);
  });

  test('goes to the frame on display and to the first one', async () => {
    const viewport = await openVideo(await serveGreyStepsWithoutRange());
    const shown = await playAndPause(viewport, 300);

    await viewport.setFrameNumber(shown);
    await viewport.seek(viewport.getCurrentTime());
    expect(frameOnScreen(viewport.element)).toBe(shown);

    await viewport.setFrameNumber(1);
    await expect.poll(() => frameOnScreen(viewport.element)).toBe(1);
    expect(namedFrames(viewport)).toEqual([1, 1, 1]);
  });

  test('plays on past the end when it loops', async () => {
    const viewport = await openVideo(await serveGreyStepsWithoutRange());
    const shown = await playAndPause(viewport, 2600);

    expect(shown).toBeLessThan(45);
    expect(namedFrames(viewport)).toEqual([shown, shown, shown]);
  });
});

test('a video that the browser can seek goes to each frame, also after a pause', async () => {
  const viewport = await openVideo();
  const shown = await playAndPause(viewport, 300);

  expect(namedFrames(viewport)).toEqual([shown, shown, shown]);
  await viewport.setFrameNumber(37);
  expect(frameOnScreen(viewport.element)).toBe(37);
  await viewport.seek(1.95);
  expect(frameOnScreen(viewport.element)).toBe(59);
  expect(namedFrames(viewport)).toEqual([59, 59, 59]);
});
