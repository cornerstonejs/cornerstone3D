import { expect, test } from '@playwright/test';
import type { Types } from '@cornerstonejs/core';
import { createExampleUrl } from './utils/createExampleUrl';

type ExampleWindow = typeof window & {
  cornerstone: typeof import('@cornerstonejs/core');
};

test('an image over time waits for its groups and leaves out an incomplete one', async ({
  page,
}) => {
  const volumeId = 'cornerstoneStreamingDynamicImageVolume:CT_VOLUME_ID';
  const status = page.locator('#status');
  const generate = page.getByRole('button', { name: 'Generate Image' });
  // The page shows five groups of the series. All images wait for the click, and
  // one image of the third group is lost.
  let lost: string;
  let open: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  await page.exposeFunction('loseImage', (uid: string) => (lost = uid));
  await page.route('**/frames/*', async (route) => {
    await gate;
    if (route.request().url().includes(lost))
      await route.fulfill({ status: 503 });
    else await route.continue();
  });
  await page.addInitScript((id) => {
    const wait = setInterval(() => {
      const volume = (window as ExampleWindow).cornerstone?.cache.getVolume(
        id
      ) as Types.IDynamicImageVolume;
      if (!volume) return;
      clearInterval(wait);
      const imageId = volume.getDimensionGroupImageIds(3).at(-1);
      (window as unknown as { loseImage(uid: string): void }).loseImage(
        imageId.match(/instances\/([\d.]+)/)[1]
      );
    });
  }, volumeId);

  await page.goto(createExampleUrl('generateImageFromTimeData.html').href);
  await expect(page.locator('input[type=range]')).toBeVisible({
    timeout: 90000,
  });
  await expect.poll(() => lost, { timeout: 30000 }).toBeTruthy();
  await generate.click();
  await expect(status).toHaveText(
    'SUM of the groups 1, 2, 3, 4, 5: waiting for the images'
  );
  open();
  await expect(status).toContainText(
    'Dimension group 3 is not fully loaded: 1 of 235 slices are missing',
    { timeout: 90000 }
  );

  await page.fill('#groups', '1,2,4,5');
  await generate.click();
  await expect(status).toHaveText('SUM of the groups 1, 2, 4, 5: done');
  const difference = await page.evaluate((id) => {
    const { cache } = (window as ExampleWindow).cornerstone;
    const source = cache.getVolume(id) as Types.IDynamicImageVolume;
    const result = cache.getVolume(
      'cornerstoneStreamingImageVolume:PT_VOLUME_ID'
    );
    const [width, height, depth] = source.dimensions;
    const slice = depth >> 1;
    const images = [1, 2, 4, 5].map((group) =>
      cache
        .getImage(source.getDimensionGroupSliceImageIds(group)[slice])
        .voxelManager.getScalarData()
    );
    let largest = 0;
    for (let i = 0; i < width * height; i++) {
      const sum = images.reduce((total, image) => total + image[i], 0);
      const value = result.voxelManager.getAtIndex(slice * width * height + i);
      largest = Math.max(
        largest,
        Math.abs(Number(value) - sum) / Math.max(1, sum)
      );
    }
    return largest;
  }, volumeId);
  expect(difference).toBeLessThan(1e-5);

  await page.fill('#groups', '0,1');
  await generate.click();
  await expect(status).toContainText('Dimension group 0 does not exist');
});

test('priority loading asks for both series from the middle outwards, once', async ({
  page,
}) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    const match = request.url().match(/instances\/([\d.]+)\/frames/);
    if (match) asked.push(match[1]);
  });
  await page.goto(createExampleUrl('volumePriorityLoading.html').href);
  await page.waitForFunction(
    () => {
      const { cache } = (window as ExampleWindow).cornerstone ?? {};
      return ['CT', 'PT'].every(
        (name) =>
          cache?.getVolume(`cornerstoneStreamingImageVolume:${name}_VOLUME_ID`)
            ?.loadStatus?.loaded
      );
    },
    null,
    { timeout: 90000 }
  );
  const [ct, pt] = await page.evaluate(() =>
    ['CT', 'PT'].map((name) =>
      (window as ExampleWindow).cornerstone.cache
        .getVolume(`cornerstoneStreamingImageVolume:${name}_VOLUME_ID`)
        .imageIds.map((id) => id.match(/instances\/([\d.]+)/)[1])
    )
  );
  expect(new Set(asked).size).toBe(asked.length);
  expect(asked).toHaveLength(ct.length + pt.length);
  const first = asked.slice(0, 20);
  for (const images of [ct, pt]) {
    const places = first
      .map((uid) => images.indexOf(uid))
      .filter((index) => index >= 0);
    expect(places).toHaveLength(10);
    for (const place of places)
      expect(Math.abs(place - images.length / 2)).toBeLessThan(8);
  }
});
