import { test } from 'playwright-test-coverage';
import {
  checkForCanvasSnapshot,
  visitExample,
  screenShotPaths,
  waitForViewportsRendered,
} from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitExample(page, 'labelmapRendering', {
    waitForNetwork: false,
    waitForDom: false,
  });
  // visitExample gives up on the CT after 15 s and goes on. On a busy runner
  // slices still arrive later, and a reformat would miss them.
  await waitForViewportsRendered(page, { timeout: 60000 });
});

test.describe('Labelmap Rendering', async () => {
  test('should render the labelmap in axial/coronal/sagittal orientations', async ({
    page,
  }) => {
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.labelmapRendering.axial,
      0
    );

    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.labelmapRendering.coronal,
      1
    );

    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.labelmapRendering.sagittal,
      2
    );
  });
});
