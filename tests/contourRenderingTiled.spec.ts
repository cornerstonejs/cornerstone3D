import { visitTiledExample } from './utils/visitTiledExample';
import { test } from 'playwright-test-coverage';
import { checkForCanvasSnapshot, screenShotPaths } from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitTiledExample(page, 'contourRendering');
});

test.describe('Contour Rendering', async () => {
  test('should add a contour as a segmentation to a volume viewport', async ({
    page,
  }) => {
    await checkForCanvasSnapshot(
      page,
      'canvas.cornerstone-canvas',
      screenShotPaths.contourRenderingTiled.viewport
    );
  });
});
