import { visitTiledExample } from './utils/visitTiledExample';
import { test } from 'playwright-test-coverage';
import { checkForCanvasSnapshot, screenShotPaths } from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitTiledExample(page, 'volumeBasic');
});

test.describe('Basic Volume', async () => {
  test('should display a single DICOM series in a Volume viewport.', async ({
    page,
  }) => {
    // Now take the screenshot
    await checkForCanvasSnapshot(
      page,
      '.cornerstone-canvas',
      screenShotPaths.volumeBasicTiled.viewport
    );
  });
});
