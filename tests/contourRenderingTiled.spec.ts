import { visitTiledExample } from './utils/visitTiledExample';
import { test } from 'playwright-test-coverage';
import { checkContourSelection } from './utils/checkContourSelection';
import { screenShotPaths } from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitTiledExample(page, 'contourRendering');
});

test.describe('Contour Rendering', async () => {
  test('keeps a contour visible before, during and after selection', async ({
    page,
  }) => {
    await checkContourSelection(
      page,
      screenShotPaths.contourRenderingTiled.viewport
    );
  });
});
