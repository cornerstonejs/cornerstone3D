import { wheelOverCanvas } from '../utils/wheelOverCanvas';
import { expect, test } from '@playwright/test';
import { createExampleUrl, getVisibleViewportCanvas } from '../utils/index';
import {
  readViewportPixels,
  countContentPixels,
} from '../utils/viewportPixels';

const ct = 'packages/dicomImageLoader/examplesOld/test-images/CTImage.dcm';
for (const example of ['local', 'localAdvanced', 'localCPU']) {
  for (const method of ['picker', 'drop']) {
    test(`${example} accepts a local CT by ${method} after scrolling an empty pane`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(createExampleUrl(example + '.html').href);
      const canvas = getVisibleViewportCanvas(page);
      await canvas.hover();
      await wheelOverCanvas(canvas, 120);
      const advanced = example === 'localAdvanced';
      await expect(page.locator('#selectFile')).toHaveCount(advanced ? 0 : 1);
      if (method === 'drop') {
        const input = await page.evaluateHandle(() => {
          const file = document.createElement('input');
          file.type = 'file';
          return file;
        });
        await input.setInputFiles(ct);
        await canvas.evaluate((el, input) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(input.files[0]);
          el.dispatchEvent(
            new DragEvent('drop', {
              dataTransfer,
              bubbles: true,
              cancelable: true,
            })
          );
        }, input);
      } else if (advanced) {
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Local file' }).click();
        await (await chooser).setFiles(ct);
      } else {
        await page.locator('#selectFile').setInputFiles(ct);
      }

      // The decode workers load their scripts only now, which takes seconds
      // on a busy runner. The example fills all fields at once.
      await expect(page.locator('#numberofimages')).toHaveText('1', {
        timeout: 30000,
      });
      await expect(page.locator('#modality')).toHaveText('CT');
      await expect(page.locator('#rows')).toHaveText('512');
      const pixels = await readViewportPixels(page);
      expect(countContentPixels(pixels)).toBeGreaterThan(
        0.05 * pixels.width * pixels.height
      );
      expect(errors).toEqual([]);
    });
  }
}
