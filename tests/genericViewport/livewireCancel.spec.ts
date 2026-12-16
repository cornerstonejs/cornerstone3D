import { expect, test } from '@playwright/test';
import { createExampleUrl, getVisibleViewportCanvas } from '../utils/index';

for (const example of ['livewireContour', 'livewireContourSegmentation']) {
  test(`${example} cancels the active contour with Escape and preserves completed contours`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(createExampleUrl(example + '.html').href);
    await page.waitForFunction(
      () => {
        const core = (
          window as Window & {
            cornerstone?: typeof import('@cornerstonejs/core');
          }
        ).cornerstone;
        return core?.cache.getVolume(
          'cornerstoneStreamingImageVolume:CT_VOLUME_ID'
        )?.loadStatus.loaded;
      },
      undefined,
      { timeout: 60000 }
    );
    const ids = () =>
      page.evaluate(() => {
        const { cornerstoneTools } = window as Window & {
          cornerstoneTools: typeof import('@cornerstonejs/tools');
        };
        return cornerstoneTools.annotation.state
          .getAllAnnotations()
          .map((a) => a.annotationUID);
      });
    const panes = page.locator('[data-viewport-uid]');
    await expect(panes).toHaveCount(3);
    for (const index of [0, 1, 2]) {
      const canvas = getVisibleViewportCanvas(page, index);
      const { width, height } = await canvas.boundingBox();
      const at = (x: number, y: number) => ({
        position: { x: x * width, y: y * height },
      });
      const click = (x: number, y: number) => canvas.click(at(x, y));
      const outlines = panes.nth(index).locator('svg polyline, svg path');
      const before = await ids();
      const count = await outlines.count();
      await click(0.34, 0.42);
      await click(0.46, 0.55);
      await canvas.hover(at(0.61, 0.5));
      await expect.poll(ids).toHaveLength(before.length + 1);
      await expect.poll(() => outlines.count()).toBeGreaterThan(count);
      await page.keyboard.press('Escape');
      await canvas.hover(at(0.51, 0.34));
      await expect.poll(ids).toEqual(before);
      await expect(outlines).toHaveCount(count);
      expect(errors).toEqual([]);
    }

    const canvas = getVisibleViewportCanvas(page, 0);
    const { width, height } = await canvas.boundingBox();
    for (const [x, y] of [
      [0.34, 0.46],
      [0.48, 0.34],
      [0.62, 0.5],
      [0.44, 0.58],
      [0.34, 0.46],
    ]) {
      await canvas.click({ position: { x: x * width, y: y * height } });
    }
    // The last click completes after the tool has ruled out a double click.
    // A segmentation stroke can become a new contour during that operation.
    await page.waitForFunction(
      () => {
        const { cornerstoneTools } = window as Window & {
          cornerstoneTools: typeof import('@cornerstonejs/tools');
        };
        const all = cornerstoneTools.annotation.state.getAllAnnotations();
        return all.length === 1 && all[0].data.contour?.closed;
      },
      undefined,
      { timeout: 6000 }
    );
    const complete = await ids();
    await canvas.click({ position: { x: 0.7 * width, y: 0.4 * height } });
    await expect.poll(ids).toHaveLength(2);
    await page.keyboard.press('Escape');
    await expect.poll(ids).toEqual(complete);
    expect(errors).toEqual([]);
  });
}
