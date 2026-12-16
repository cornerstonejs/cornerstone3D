import { manipulateAndScreenshotAll } from '../utils/manipulateAndScreenshotAll';
import { expect, test } from '@playwright/test';
import {
  createExampleUrl,
  checkForCanvasSnapshot,
  expectAnnotationText,
  expectViewportRuntime,
  getPlainVolumeSliceRenderMode,
  getVisibleViewportCanvas,
  screenShotPaths,
} from '../utils/index';

// The drawn length is geometry-derived (canvas center → center+(100,100)) and
// identical on every plane for this volume, so the rendered label is stable
// across GPU/CPU and axial/sagittal. It is asserted explicitly and hidden from
// the screenshots because font rasterization — not the measurement — is what
// drifts between CI environments. See expectAnnotationText / hideAnnotationText.
const EXPECTED_LENGTH_LABEL = '138 mm';

const EXAMPLE = 'genericVolumeAnnotationTools';
const SETTLE_MS = 5000;
const EXAMPLE_BOOTSTRAP_TIMEOUT_MS = 30000;

function navigateToExample(params?: Record<string, string>) {
  return async ({ page }) => {
    const url = createExampleUrl(EXAMPLE + '.html');

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
    }

    await page.goto(url.toString());
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('div#content', {
      timeout: EXAMPLE_BOOTSTRAP_TIMEOUT_MS,
    });
    await page.waitForLoadState('networkidle', {
      timeout: EXAMPLE_BOOTSTRAP_TIMEOUT_MS,
    });
    await page.waitForTimeout(SETTLE_MS);
  };
}

async function drawLengthMeasurement(page, locator) {
  // Mirror tests/utils/simulateDrag.ts so the resulting length line endpoints
  // are pixel-identical to the legacy volumeAnnotation baseline (drag from
  // canvas center to center + (100, 100), clamped to the canvas bounds).
  // The example's flex-wrap layout pushes the third viewport below the
  // default 1280x720 browser viewport, so scroll it into view first; mouse
  // coordinates are viewport-relative and would otherwise miss the canvas.
  await locator.scrollIntoViewIfNeeded();

  const box = await locator.boundingBox();

  if (!box) {
    throw new Error('Canvas element is not visible');
  }

  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const maxMoveX = Math.min(100, box.x + box.width - centerX);
  const maxMoveY = Math.min(100, box.y + box.height - centerY);
  const endX = centerX + maxMoveX;
  const endY = centerY + maxMoveY;

  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(endX, endY);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

async function expectRenderedLengthAnnotation(page, viewportIndex: number) {
  const viewport = page.locator('[data-viewport-uid]').nth(viewportIndex);
  const renderedAnnotationNodes = viewport.locator(
    'svg.svg-layer line[data-id$="-line"]'
  );

  await expect
    .poll(async () => renderedAnnotationNodes.count(), {
      message: `expected viewport ${viewportIndex} to render annotation SVG nodes`,
    })
    .toBeGreaterThan(0);
}

async function drawAndExpectLengthAnnotation(page, viewportIndex: number) {
  const locator = getVisibleViewportCanvas(page, viewportIndex);

  await drawLengthMeasurement(page, locator);
  await expectRenderedLengthAnnotation(page, viewportIndex);
}

// ---------------------------------------------------------------------------
// Length measurement + sagittal tests
// ---------------------------------------------------------------------------

test.describe('Volume Annotation - Next (GPU)', () => {
  test.beforeEach(navigateToExample());

  test('should use PlanarViewport GPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_AXIAL_STACK',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'volume-annotation-tools-next:source':
            getPlainVolumeSliceRenderMode(),
        },
      },
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_SAGITTAL_STACK',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'volume-annotation-tools-next:source':
            getPlainVolumeSliceRenderMode(),
        },
      },
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_OBLIQUE_STACK',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'volume-annotation-tools-next:source':
            getPlainVolumeSliceRenderMode(),
        },
      },
    ]);
  });

  test('should draw a length measurement (next GPU)', async ({ page }) => {
    const locator = getVisibleViewportCanvas(page, 0);
    await drawLengthMeasurement(page, locator);
    await expectAnnotationText(page, 0, EXPECTED_LENGTH_LABEL);
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.volumeAnnotationNext.length,
      0,
      { hideAnnotationText: true }
    );
  });

  test('should draw a length measurement on sagittal (next GPU)', async ({
    page,
  }) => {
    const sagittal = getVisibleViewportCanvas(page, 1);
    await drawLengthMeasurement(page, sagittal);
    await expectAnnotationText(page, 1, EXPECTED_LENGTH_LABEL);
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.volumeAnnotationNext.sagittal,
      1,
      { hideAnnotationText: true }
    );
  });

  test('should render length measurements on sagittal and oblique planes (next GPU)', async ({
    page,
  }) => {
    await drawAndExpectLengthAnnotation(page, 1);
    await drawAndExpectLengthAnnotation(page, 2);
  });

  test('should scroll, zoom, and pan all viewports (next GPU)', async ({
    page,
  }) => {
    await manipulateAndScreenshotAll(page, {
      axial: screenShotPaths.volumeAnnotationNext.axialManip,
      sagittal: screenShotPaths.volumeAnnotationNext.sagittalManip,
      oblique: screenShotPaths.volumeAnnotationNext.obliqueManip,
    });
  });
});

test.describe('Volume Annotation - Next (CPU)', () => {
  test.beforeEach(navigateToExample({ cpu: 'true' }));

  test('should use PlanarViewport CPU runtime', async ({ page }) => {
    await expectViewportRuntime(page, [
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_AXIAL_STACK',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'volume-annotation-tools-next:source': 'canvasCpuSlice',
        },
      },
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_SAGITTAL_STACK',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'volume-annotation-tools-next:source': 'canvasCpuSlice',
        },
      },
      {
        renderingEngineId: 'myRenderingEngine',
        viewportId: 'CT_OBLIQUE_STACK',
        constructorName: 'PlanarViewport',
        type: 'planar',
        renderModesByDisplaySetId: {
          'volume-annotation-tools-next:source': 'canvasCpuSlice',
        },
      },
    ]);
  });

  test('should draw a length measurement (next CPU)', async ({ page }) => {
    const locator = getVisibleViewportCanvas(page, 0);
    await drawLengthMeasurement(page, locator);
    await expectAnnotationText(page, 0, EXPECTED_LENGTH_LABEL);
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.volumeAnnotationNext.cpuLength,
      0,
      { hideAnnotationText: true }
    );
  });

  test('should draw a length measurement on sagittal (next CPU)', async ({
    page,
  }) => {
    const sagittal = getVisibleViewportCanvas(page, 1);
    await drawLengthMeasurement(page, sagittal);
    await expectAnnotationText(page, 1, EXPECTED_LENGTH_LABEL);
    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.volumeAnnotationNext.cpuSagittal,
      1,
      { hideAnnotationText: true }
    );
  });

  test('should render length measurements on sagittal and oblique planes (next CPU)', async ({
    page,
  }) => {
    await drawAndExpectLengthAnnotation(page, 1);
    await drawAndExpectLengthAnnotation(page, 2);
  });

  test('should scroll, zoom, and pan all viewports (next CPU)', async ({
    page,
  }) => {
    await manipulateAndScreenshotAll(page, {
      axial: screenShotPaths.volumeAnnotationNext.cpuAxialManip,
      sagittal: screenShotPaths.volumeAnnotationNext.cpuSagittalManip,
      oblique: screenShotPaths.volumeAnnotationNext.cpuObliqueManip,
    });
  });
});
