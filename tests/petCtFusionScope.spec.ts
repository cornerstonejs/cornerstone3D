import { expect, test, type Page } from '@playwright/test';
import { createExampleUrl } from './utils/createExampleUrl';

const lengthOnCt =
  'Length: shown (frame of reference, displaySet and dimensionGroup match)';
const maskShown = 'Mask: shown (frame of reference and dimensionGroup match)';

const lines = (page: Page, id: string) =>
  page.locator(`#${id}-viewport svg line`).count();

test('the built-in scope and the eye decide what each PET/CT viewport shows', async ({
  page,
}) => {
  page.on('pageerror', (error) =>
    expect.soft(error, error.message).toBeUndefined()
  );
  await page.goto(createExampleUrl('petCtFusionScope.html').href);
  const ct = page.locator('#ct-status li');
  const pet = page.locator('#pet-status li');
  const fusion = page.locator('#fusion-status li');

  // The length belongs to the CT and to the fusion, which includes the CT.
  // The mask made from the CT shares their frame of reference.
  await expect(ct).toHaveText([lengthOnCt, maskShown], { timeout: 90000 });
  await expect(pet).toHaveText([
    'Length: not in this viewport (displaySet rule)',
    maskShown,
  ]);
  await expect(fusion).toHaveText([lengthOnCt, maskShown]);
  await expect.poll(() => lines(page, 'ct')).toBeGreaterThan(0);
  await expect.poll(() => lines(page, 'fusion')).toBeGreaterThan(0);
  expect(await lines(page, 'pet')).toBe(0);

  await page.check('#pet-scope');
  await expect(pet).toHaveText([
    'Length: shown (frame of reference and dimensionGroup match)',
    maskShown,
  ]);
  await expect.poll(() => lines(page, 'pet')).toBeGreaterThan(0);

  await page.check('#pet-eye');
  await expect(pet).toHaveText([
    'Length: hidden (its eye is closed in this viewport)',
    maskShown,
  ]);
  await expect.poll(() => lines(page, 'pet')).toBe(0);

  // A closed eye does not bring a length into a viewport that leaves it out.
  await page.uncheck('#pet-scope');
  await expect(pet).toHaveText([
    'Length: not in this viewport (displaySet rule)',
    maskShown,
  ]);
  await page.uncheck('#pet-eye');
  await expect(pet).toHaveText([
    'Length: not in this viewport (displaySet rule)',
    maskShown,
  ]);
  expect(await lines(page, 'pet')).toBe(0);
  await expect(ct).toHaveText([lengthOnCt, maskShown]);
  await expect(fusion).toHaveText([lengthOnCt, maskShown]);
});
