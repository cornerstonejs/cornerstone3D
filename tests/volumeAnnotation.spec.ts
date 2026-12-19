import { manipulateAndScreenshotAll } from './utils/manipulateAndScreenshotAll';
import { test } from 'playwright-test-coverage';
import {
  visitExample,
  checkForCanvasSnapshot,
  screenShotPaths,
  simulateDrag,
} from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitExample(page, 'volumeAnnotationTools');
});

test.describe('Volume Annotation Tools', async () => {
  test('should draw a length measurement on the viewport', async ({ page }) => {
    const locator = page.locator('.cornerstone-canvas').nth(0);
    await simulateDrag(page, locator, { steps: 10 });
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.volumeAnnotation.lengthTool,
      0,
      // Absorb sub-pixel font drift on the "138 mm" label across CI
      // environments; a missing/mis-drawn annotation differs by far more.
      { maxDiffPixelRatio: 0.003 }
    );
  });

  test('should scroll, zoom, and pan all viewports', async ({ page }) => {
    await manipulateAndScreenshotAll(page, {
      axial: screenShotPaths.volumeAnnotation.axialManip,
      sagittal: screenShotPaths.volumeAnnotation.sagittalManip,
      oblique: screenShotPaths.volumeAnnotation.obliqueManip,
    });
  });
});
