import { test, expect } from 'playwright-test-coverage';
import {
  visitExample,
  simulateClicksOnElement,
  getVisibleViewportCanvas,
  waitForViewportsRendered,
} from './utils/index';

test.beforeEach(async ({ page }) => {
  await visitExample(page, 'rectangleROIStartEndThresholdWithSegmentation');
  // visitExample gives up on the PET after 15 s and goes on. On a busy runner
  // slices still arrive later, and the statistics would leave them out.
  await waitForViewportsRendered(page, { timeout: 60000 });
});

// The UI numbers slices from one. jumpToSlice takes a zero-based index,
// and the threshold includes both endpoints.
const testCases = [
  {
    name: 'Slice 1-5 Threshold 0.41% Statistics',
    startSlice: 0,
    endSlice: 4,
    threshold: 0.41,
    maxRelative: true,
    expectedStats: {
      // From MIM
      kurtosis: 6.38,
      max: 1.41,
      mean: 0.99,
      median: 1,
      min: 0.58,
      stdDev: 0.09,
      skewness: -1.97,
      //peakValue: 1.09, // edge case (start/end slice issue)
      lesionGlycolysis: 474.68,
      volume: 479.34,
    },
  },
  {
    name: 'Slice 10-15 0.41% Threshold Statistics',
    startSlice: 9,
    endSlice: 14,
    threshold: 0.41,
    maxRelative: true,
    expectedStats: {
      // From MIM
      kurtosis: 10.04,
      max: 1.09,
      mean: 0.97,
      median: 1,
      min: 0.45,
      stdDev: 0.1,
      skewness: -3.17,
      peakValue: 1.05,
      lesionGlycolysis: 572.68,
      volume: 589.97,
    },
  },
  {
    name: 'Slice 1-5 Threshold 0.8 Statistics',
    startSlice: 0,
    endSlice: 4,
    threshold: 0.8,
    maxRelative: false,
    expectedStats: {
      // From MIM
      kurtosis: 2.7,
      max: 1.41,
      mean: 1,
      median: 1.01,
      min: 0.8,
      stdDev: 0.06,
      skewness: -0.08,
      //peakValue: 1.09, // edge case (start/end slice issue)
      lesionGlycolysis: 459.44,
      volume: 457.4,
    },
  },
  {
    name: 'Slice 10-15 0.8 Threshold Statistics',
    startSlice: 9,
    endSlice: 14,
    threshold: 0.8,
    maxRelative: false,
    expectedStats: {
      // From MIM
      kurtosis: 7.48,
      max: 1.09,
      mean: 1,
      median: 1,
      min: 0.8,
      stdDev: 0.04,
      skewness: -2.27,
      peakValue: 1.05,
      lesionGlycolysis: 546.97,
      volume: 549.28,
    },
  },
];

testCases.forEach(
  ({ name, startSlice, endSlice, threshold, maxRelative, expectedStats }) => {
    test(name, async ({ page }) => {
      // Jump to slice - Move to utils?
      const jumpToSlice = async (sliceIndex) => {
        await page.evaluate((index) => {
          const cornerstone = window.cornerstone;
          cornerstone.utilities.jumpToSlice(
            cornerstone.getEnabledElementByViewportId('PT_AXIAL').viewport
              .element,
            { imageIndex: index }
          );
        }, sliceIndex);
      };

      // Set threshold if provided
      if (threshold) {
        await page.locator('#thresholdSlider').fill(threshold.toString());
      }

      if (!maxRelative) {
        await page.locator('#thresholdMaxRelative').uncheck();
      }

      // Goto start slice
      await jumpToSlice(startSlice);

      // Define region
      const locator = getVisibleViewportCanvas(page, 0);
      await simulateClicksOnElement({
        locator,
        points: [
          { x: 10, y: 10 },
          { x: 400, y: 400 },
        ],
      });

      // Set start slice
      await page.getByRole('button', { name: 'Set Start Slice' }).click();

      // Goto end slice
      await jumpToSlice(endSlice);

      const statisticsBeforeEndSlice = await page.evaluateHandle(
        () =>
          window.cornerstoneTools.annotation.state.getAllAnnotations()[0]?.data
            .cachedStats.statistics
      );

      // Set end slice
      await page.getByRole('button', { name: 'Set End Slice' }).click();

      await page.waitForFunction(
        (statisticsBefore) => {
          const [annotation] =
            window.cornerstoneTools.annotation.state.getAllAnnotations();
          const statistics = annotation?.data.cachedStats.statistics;

          return (
            annotation?.invalidated === false &&
            !!statistics &&
            !Array.isArray(statistics) &&
            statistics !== statisticsBefore
          );
        },
        statisticsBeforeEndSlice,
        { timeout: 10000 }
      );

      // Run threshold over ROI
      await page.getByRole('button', { name: 'Run Segmentation' }).click();

      // Get calculations
      const stats = await page.evaluate(() => {
        // Access csTools from window object
        const cornerstoneTools = window.cornerstoneTools;

        // calculate Statistics over threshold region
        const segmentationId = 'MY_SEGMENTATION_ID'; // from example page
        return cornerstoneTools.utilities.segmentation.getStatistics({
          segmentationId,
          segmentIndices: 1,
          mode: 'individual',
        });
      });

      // Check Calculations
      for (const stat in expectedStats) {
        if (stat === 'lesionGlycolysis' || stat === 'volume') {
          await expect
            .soft(stats['1'][stat].value / 1000)
            .toBeCloseTo(expectedStats[stat], 1);
        } else {
          await expect
            .soft(stats['1'][stat].value)
            .toBeCloseTo(expectedStats[stat], 2);
        }
      }
    });
  }
);
