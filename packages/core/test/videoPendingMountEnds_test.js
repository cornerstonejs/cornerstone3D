import * as cornerstone3D from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  TEST_VIDEO,
  addPendingVideoMetadata,
  addTestVideoMetadata,
  waitFor,
} from '../../../utils/test/testUtilsVideo';

const { Enums, utilities } = cornerstone3D;
const { ViewportType, Events } = Enums;

const renderingEngineId = utilities.uuidv4();
const viewportId = 'videoPendingMountEnds';

/** The image id of a video whose server never answers. */
const STUCK_IMAGE_ID =
  'wadors:https://stuck.video/studies/1/series/2/instances/4/frames/1';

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

describe('A video mount that waits for a video whose server never answers -- ', () => {
  let renderingEngine;
  let stuck;
  let videoUrl;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    }).renderingEngine;
    videoUrl = addTestVideoMetadata();
    stuck = addPendingVideoMetadata(STUCK_IMAGE_ID);
    testUtils.createViewports(renderingEngine, {
      width: 400,
      height: 300,
      useEnableElement: true,
      orientation: null,
      viewportId,
      viewportType: ViewportType.VIDEO,
    });
  });

  afterEach(function () {
    stuck?.dispose();
    URL.revokeObjectURL(videoUrl);
    cornerstone3D.displaySetRegistry.clear();
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
  });

  it('ends at once when the element is disabled, and lets the browser drop the request of its video', async function () {
    const viewport = renderingEngine.getViewport(viewportId);
    const pending = viewport.setDisplaySets({ displaySetId: STUCK_IMAGE_ID });

    await waitFor(() => stuck.mediaSource.readyState === 'open', 5000);

    const video = viewport.element.querySelector('video');
    const sourceClosed = new Promise((resolve) =>
      stuck.mediaSource.addEventListener('sourceclose', resolve, {
        once: true,
      })
    );

    expect(await outcomeOf(pending, 300)).toBe('pending');

    renderingEngine.disableElement(viewportId);

    expect(await outcomeOf(pending, 100)).toBe('resolved');
    expect(video.isConnected).toBe(false);
    expect(await outcomeOf(sourceClosed, 2000)).toBe('resolved');
  }, 30000);

  it('ends a pending addDisplaySet at once when a setDisplaySets starts: the add binds nothing and fires nothing', async function () {
    const viewport = renderingEngine.getViewport(viewportId);
    const added = [];

    viewport.element.addEventListener(Events.DISPLAY_SETS_CHANGED, (evt) =>
      added.push(evt.detail.added)
    );

    const pendingAdd = viewport.addDisplaySet(STUCK_IMAGE_ID);

    await waitFor(() => stuck.mediaSource.readyState === 'open', 5000);
    expect(await outcomeOf(pendingAdd, 300)).toBe('pending');

    const newer = viewport.setDisplaySets({
      displaySetId: TEST_VIDEO.imageId,
    });

    expect(await outcomeOf(pendingAdd, 100)).toBe('resolved');

    await newer;

    expect(viewport.element.querySelectorAll('video').length).toBe(1);
    expect(viewport.getDisplaySets()).toEqual([
      { displaySetId: TEST_VIDEO.imageId, options: { role: 'source' } },
    ]);
    expect(added).toEqual([[TEST_VIDEO.imageId]]);
  }, 30000);
});
