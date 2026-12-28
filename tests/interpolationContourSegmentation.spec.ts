import type { Types as ToolTypes } from '@cornerstonejs/tools';
import { test } from 'playwright-test-coverage';
import { expect, type Page, type Locator } from '@playwright/test';
import {
  checkForCanvasSnapshot,
  visitExample,
  screenShotPaths,
} from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitExample(page, 'interpolationContourSegmentation');
});

test.describe('Contour Freehand Annotation Tool', async () => {
  test('should draw a spline contour segmentation when SplineContourSegmentationTool is selected', async ({
    page,
  }) => {
    const canvas = await page.locator('canvas.cornerstone-canvas').first();

    await drawSplineContourSegmentationTool({
      page,
      canvas,
      segmentIndex: undefined,
    });

    // A change to the underlying CT sampler can change this screenshot.
    // Check the closed segmentation independently in canvas coordinates.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const { cornerstone, cornerstoneTools } = window as typeof window & {
            cornerstone: typeof import('@cornerstonejs/core');
            cornerstoneTools: typeof import('@cornerstonejs/tools');
          };
          const viewport = cornerstone
            .getRenderingEngine('myRenderingEngine')
            .getViewport('CT_ACQUISITION');
          const contours = cornerstoneTools.annotation.state.getAnnotations({
            collectionId: 'SEGMENTATION_ID_STACK',
          }) as ToolTypes.ContourSegmentationAnnotation[];
          if (contours.length !== 1) return;
          const { contour, segmentation } = contours[0].data;
          if (
            !contour?.closed ||
            !contour.polyline ||
            contour.holes?.length ||
            segmentation?.segmentIndex !== 1
          )
            return;
          const points = contour.polyline.map((point) =>
            viewport.worldToCanvas(point)
          );
          // Use the absolute area so either winding order works.
          return (
            Math.abs(
              points.reduce((sum, [x, y], i) => {
                const [u, v] = points[(i + 1) % points.length];
                return sum + x * v - y * u;
              }, 0)
            ) / 2
          );
        })
      )
      .toBeCloseTo(33555.335, 0);

    await checkForCanvasSnapshot(
      page,
      '',
      screenShotPaths.interpolationContourSegmentation
        .splineContourSegmentationTool,
      0
    );
  });
});

async function drawSpline({ page, canvas, points, segmentIndex = 1 }) {
  await page.getByRole('combobox').first().selectOption(String(segmentIndex));

  for (const point of points) {
    await canvas.click({
      position: {
        x: point[0],
        y: point[1],
      },
    });
  }
}

async function drawSplineContourSegmentationTool({
  page,
  canvas,
  segmentIndex,
}: {
  page: Page;
  canvas: Locator;
  segmentIndex: number | undefined;
}) {
  await page
    .getByRole('combobox')
    .nth(1)
    .selectOption('SplineContourSegmentationTool');

  const points = [
    [94, 246],
    [128, 252],
    [149, 265],
    [150, 279],
    [146, 294],
    [144, 306],
    [156, 302],
    [182, 313],
    [184, 324],
    [197, 334],
    [209, 357],
    [212, 409],
    [179, 449],
    [146, 463],
    [129, 452],
    [110, 446],
    [72, 439],
    [55, 428],
    [46, 416],
    [35, 411],
    [23, 396],
    [7, 349],
    [9, 308],
    [15, 264],
    [36, 242],
    [63, 239],
    [94, 245],
  ];

  await drawSpline({ page, canvas, points, segmentIndex });
}
