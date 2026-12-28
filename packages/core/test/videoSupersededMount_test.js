import * as cornerstone3D from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  TEST_VIDEO,
  addPendingVideoMetadata,
  addTestVideoMetadata,
  waitFor,
} from '../../../utils/test/testUtilsVideo';

const { Enums, utilities } = cornerstone3D;
const { ViewportType } = Enums;

const renderingEngineId = utilities.uuidv4();
const viewportId = 'videoSupersededMount';

/** The image id of a video whose server never answers. */
const STUCK_IMAGE_ID =
  'wadors:https://stuck.video/studies/1/series/2/instances/3/frames/1';

/** Settles a promise or gives `'pending'` after `ms`. */
function outcomeOf(promise, ms) {
  return Promise.race([
    promise.then(
      () => 'resolved',
      (error) => error
    ),
    new Promise((resolve) => setTimeout(() => resolve('pending'), ms)),
  ]);
}

describe('A video mount that a newer setDisplaySets supersedes while its server never answers -- ', () => {
  let renderingEngine;
  let pending;
  let videoUrl;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    }).renderingEngine;
  });

  afterEach(function () {
    pending?.dispose();
    URL.revokeObjectURL(videoUrl);
    cornerstone3D.displaySetRegistry.clear();
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
  });

  it('resolves at once, removes its video element and lets the browser drop its request', async function () {
    videoUrl = addTestVideoMetadata();
    pending = addPendingVideoMetadata(STUCK_IMAGE_ID);
    const { mediaSource } = pending;

    testUtils.createViewports(renderingEngine, {
      width: 400,
      height: 300,
      useEnableElement: true,
      orientation: null,
      viewportId,
      viewportType: ViewportType.VIDEO,
    });

    const viewport = renderingEngine.getViewport(viewportId);
    const stuck = viewport.setDisplaySets({ displaySetId: STUCK_IMAGE_ID });

    await waitFor(() => mediaSource.readyState === 'open', 5000);

    const stuckVideo = viewport.element.querySelector('video');

    expect(await outcomeOf(stuck, 300)).toBe('pending');

    const sourceClosed = new Promise((resolve) =>
      mediaSource.addEventListener('sourceclose', resolve, { once: true })
    );
    const newer = viewport.setDisplaySets({
      displaySetId: TEST_VIDEO.imageId,
    });

    expect(await outcomeOf(stuck, 100)).toBe('resolved');
    expect(stuckVideo.isConnected).toBe(false);
    expect(stuckVideo.hasAttribute('src')).toBe(false);
    expect(await outcomeOf(sourceClosed, 2000)).toBe('resolved');
    expect(mediaSource.readyState).toBe('closed');

    await newer;

    const videos = Array.from(viewport.element.querySelectorAll('video'));

    expect(videos.length).toBe(1);
    expect(viewport.getDisplaySets()).toEqual([
      { displaySetId: TEST_VIDEO.imageId, options: { role: 'source' } },
    ]);
  }, 30000);
});
