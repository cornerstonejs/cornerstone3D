import { visitTiledExample } from './utils/visitTiledExample';
import { test } from 'playwright-test-coverage';
import { checkForCanvasSnapshot, screenShotPaths } from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitTiledExample(page, 'stackBasic');
});

test.describe('Basic Stack', async () => {
  test('should display a single DICOM image in a Stack viewport', async ({
    page,
  }) => {
    await checkForCanvasSnapshot(
      page,
      '.cornerstone-canvas',
      screenShotPaths.stackBasicTiled.viewport
    );
  });
});
