import { expect, test, type Page } from '@playwright/test';
import { createExampleUrl } from './utils/createExampleUrl';
import { wheelOverCanvas } from './utils/wheelOverCanvas';

const planes = { acquisition: 'none', sagittal: 'gather', coronal: 'gather' };

async function openExample(page: Page) {
  page.on('pageerror', (error) =>
    expect.soft(error, error.message).toBeUndefined()
  );
  await page.goto(createExampleUrl('mprCpuBackend.html').href);
}

/** The render plan line, then the slice, zoom and window line. */
const status = (page: Page, id: string) => page.locator(`#${id}-status li`);

async function expectPlans(page: Page, reason: string) {
  for (const [id, reslice] of Object.entries(planes)) {
    await expect(status(page, id).first()).toHaveText(
      `Render plan: backend cpu, draw canvas, reslice ${reslice}, reason ${reason}`,
      { timeout: 90000 }
    );
  }
}

/** Paced moves register on a loaded runner, where one jump can be dropped. */
async function drag(
  page: Page,
  id: string,
  button: 'left' | 'right',
  dy: number
) {
  const box = await page.locator(`#${id}-viewport`).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  await page.waitForTimeout(150);
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(x + step * 4, y + (dy * step) / 10);
    await page.waitForTimeout(30);
  }
  await page.mouse.up({ button });
}

test('the acquisition plane and two reformats draw on the CPU and respond to scroll, zoom and window', async ({
  page,
}) => {
  await openExample(page);
  await expectPlans(page, 'pinned');
  const acquisition = status(page, 'acquisition').nth(1);
  const sagittal = status(page, 'sagittal').nth(1);
  await expect(acquisition).toHaveText(
    'Slice 68 of 135, zoom 1.00, window 400, level 40'
  );
  await expect(sagittal).toHaveText(
    'Slice 257 of 512, zoom 1.00, window 400, level 40'
  );

  // The CPU draws on a canvas of its own, so aim at the viewport element.
  const element = page.locator('#sagittal-viewport');
  await element.hover();
  await wheelOverCanvas(element, 120);
  await expect(sagittal).not.toHaveText(/^Slice 257 of 512/);

  await drag(page, 'acquisition', 'right', -60);
  await expect(acquisition).not.toContainText('zoom 1.00');
  await drag(page, 'acquisition', 'left', 30);
  await expect(acquisition).not.toContainText('window 400, level 40');
  await expectPlans(page, 'pinned');
});

test('the MPR draws on the CPU without WebGL', async ({ playwright }) => {
  // This flag removes WebGL and WebGL2 from the page.
  const browser = await playwright.chromium.launch({
    args: ['--disable-3d-apis'],
  });
  try {
    const page = await browser.newPage();
    await openExample(page);
    const webgl = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      return !!(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
    });
    expect(webgl).toBe(false);
    await expectPlans(page, 'noWebGL');
    await expect(status(page, 'coronal').nth(1)).toHaveText(
      'Slice 257 of 512, zoom 1.00, window 400, level 40'
    );
  } finally {
    await browser.close();
  }
});
