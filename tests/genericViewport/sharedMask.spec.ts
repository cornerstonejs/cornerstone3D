import { expect, test } from '@playwright/test';
import { createExampleUrl } from '../utils';

for (const name of [
  'stackAndVolumeLabelmap',
  'volumeAndVolumeLabelmap',
  'stackAndStackLabelmap',
]) {
  test(
    name + ' paints the CT mask from PET and undoes it once',
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const url = createExampleUrl(name + '.html');
      if (process.env.PLAYWRIGHT_FORCE_CPU_RENDERING === 'true')
        url.searchParams.set('cpu', 'true');
      await page.goto(url.href);
      await page.waitForFunction(
        () => !!window.cornerstoneTools?.segmentation.get('SEGMENTATION')
      );

      if (name === 'stackAndVolumeLabelmap') {
        await page.getByRole('button', { name: 'Show mask on PET' }).click();
      }
      const atCenter = () =>
        page.evaluate(() => {
          const core = window.cornerstone;
          const { context, utilities } = window.cornerstoneTools;
          const pet = core
            .getRenderingEngine('myRenderingEngine')
            .getViewport('PET');
          const view = context.forViewport(pet);
          const point = pet.canvasToWorld([
            pet.element.clientWidth / 2,
            pet.element.clientHeight / 2,
          ]);
          const target = { segmentationId: 'SEGMENTATION' };
          return {
            active: view.activeSegmentationId,
            visible: view.inspect(target)?.visible,
            segment:
              utilities.segmentation.getSegmentIndexAtWorldPoint(
                target.segmentationId,
                point,
                { viewport: pet }
              ) ?? 0,
          };
        });
      const empty = { active: 'SEGMENTATION', visible: true, segment: 0 };
      const painted = { ...empty, segment: 1 };
      await expect.poll(atCenter).toEqual(empty);
      await page.locator('[data-viewport-uid="PET"]').click();
      await expect.poll(atCenter).toEqual(painted);
      await page.evaluate(() =>
        window.cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.undo()
      );
      await expect.poll(atCenter).toEqual(empty);
      await page.evaluate(() =>
        window.cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.redo()
      );
      await expect.poll(atCenter).toEqual(painted);
      expect(errors).toEqual([]);
    }
  );
}
