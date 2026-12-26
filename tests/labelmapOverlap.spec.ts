import { expect, test, type Page } from '@playwright/test';
import { createExampleUrl } from './utils/createExampleUrl';

type ExampleWindow = typeof window & {
  cornerstone: typeof import('@cornerstonejs/core');
  cornerstoneTools: typeof import('@cornerstonejs/tools');
};

/** The stored voxels of segments 1 to 3 on the image that the first pane shows,
 * as lists of offsets. */
const stored = (page: Page, segmentationId: string) =>
  page.evaluate((id) => {
    const { cornerstone, cornerstoneTools } = window as ExampleWindow;
    const { cache, getRenderingEngines } = cornerstone;
    const viewport = getRenderingEngines()[0].getViewports()[0];
    const { referencedImageId } = viewport.getViewReference();
    const { labelmaps, segmentBindings } =
      cornerstoneTools.segmentation.state.getSegmentation(id).representationData
        .Labelmap;
    return [1, 2, 3].map((index) => {
      const { labelmapId, labelValue } = segmentBindings[index];
      const { imageIds, referencedImageIds } = labelmaps[labelmapId];
      const image = cache.getImage(
        imageIds[referencedImageIds.indexOf(referencedImageId)]
      );
      const voxels: number[] = [];
      image.getPixelData().forEach((value, i) => {
        if (value === labelValue) voxels.push(i);
      });
      return voxels;
    });
  }, segmentationId);

const undo = (page: Page) =>
  page.evaluate(() =>
    (
      window as ExampleWindow
    ).cornerstone.utilities.HistoryMemo.DefaultHistoryMemo.undo()
  );

type Point = [number, number];
/** Draw in the first pane, with positions from its center. `during` runs after
 * the press, before the brush has painted anything. */
async function stroke(
  page: Page,
  from: Point,
  to: Point,
  during?: () => Promise<void>
) {
  const pane = page.locator('[data-viewport-uid]').first();
  const box = await pane.locator('canvas:visible').first().boundingBox();
  const at = ([x, y]: Point): Point => [
    box.x + box.width / 2 + x,
    box.y + box.height / 2 + y,
  ];
  const middle: Point = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  if (during) {
    // The press waits for a possible double click. Then the brush gets it, and
    // hides the cursor.
    await expect
      .poll(() => pane.evaluate((element) => element.style.cursor))
      .toBe('none');
    await during();
  }
  await page.mouse.move(...at(middle), { steps: 5 });
  await page.mouse.move(...at(to), { steps: 5 });
  await page.mouse.up();
}

/** For each segment, how many voxels it lost and how many it gained. */
const changes = (before: number[][], after: number[][]) => {
  const missing = (from: number[], to: number[]) => {
    const present = new Set(to);
    return from.filter((i) => !present.has(i)).length;
  };
  return before.map((own, n) => [
    missing(own, after[n]),
    missing(after[n], own),
  ]);
};
const nothing = [0, 0];

for (const [example, segmentationId] of [
  ['labelmapOverlapPlayground', 'LABELMAP_OVERLAP_PLAYGROUND_SEGMENTATION'],
  [
    'genericLabelmapOverlapPlayground',
    'LABELMAP_OVERLAP_PLAYGROUND_SEGMENTATION',
  ],
  ['labelmapOverlapPetCt', 'PET_CT_OVERLAP_SEGMENTATION'],
]) {
  test(`Allow Overlap decides about the next stroke: ${example}`, async ({
    page,
  }) => {
    page.on('pageerror', (error) =>
      expect.soft(error, error.message).toBeUndefined()
    );
    await page.goto(createExampleUrl(example + '.html').href);
    const read = () => stored(page, segmentationId);
    // The page selects the first segment when everything else is ready.
    await expect(async () => {
      expect(
        await page.evaluate((id) => {
          const { cornerstone, cornerstoneTools } = window as ExampleWindow;
          const pane = cornerstone.getRenderingEngines()[0].getViewports()[0];
          return (
            !!pane.getCurrentImageId() &&
            cornerstoneTools.segmentation.segmentIndex.getActiveSegmentIndex(id)
          );
        }, segmentationId)
      ).toBe(1);
      expect(await read()).toEqual([[], [], []]);
    }).toPass({ timeout: 90000 });

    const overlap = page.getByRole('button', { name: 'Allow Overlap' });
    const segment = page.getByRole('combobox').nth(1);
    const draw = (during?: () => Promise<void>) =>
      stroke(page, [-60, 0], [60, 0], during);

    await draw();
    const one = await read();
    expect(one[0].length).toBeGreaterThan(100);

    // With overlap both segments keep the shared voxels.
    await overlap.click();
    await segment.selectOption('2');
    await stroke(page, [0, -40], [0, 40]);
    const two = await read();
    expect(changes(one, two)).toEqual([nothing, [0, two[1].length], nothing]);
    expect(two[1].filter((i) => one[0].includes(i)).length).toBeGreaterThan(
      100
    );

    // Without it, the next stroke takes its voxels from both of them.
    await overlap.click();
    await segment.selectOption('3');
    await draw();
    const taken = await read();
    const third = new Set(taken[2]);
    expect(third.size).toBeGreaterThan(100);
    const under = [0, 1].map((n) => two[n].filter((i) => third.has(i)).length);
    expect(under[1]).toBeGreaterThan(100);
    expect(changes(two, taken)).toEqual([
      [under[0], 0],
      [under[1], 0],
      [0, third.size],
    ]);
    expect(await undo(page)).toBe(true);
    expect(changes(two, await read())).toEqual([nothing, nothing, nothing]);

    // Press the button with the keyboard while the mouse is down. The stroke
    // keeps the mode of its start, and the next one follows the button.
    await draw(() => overlap.press('Enter'));
    expect(changes(taken, await read())).toEqual([nothing, nothing, nothing]);
    expect(await undo(page)).toBe(true);
    await draw(() => overlap.press('Enter'));
    expect(changes(two, await read())).toEqual([
      nothing,
      nothing,
      [0, third.size],
    ]);
  });
}
