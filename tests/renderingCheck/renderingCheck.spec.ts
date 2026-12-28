import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { checkReportZip } from './reportZip';

/**
 * The rendering check page (packages/core/examples/renderingCheck) as CI runs
 * it: `?auto=1` runs the tests one after the other in this tab, asks no
 * question, and comes back to the check page, whose "Download the report
 * (zip)" saves the report that a user would send.
 *
 * RENDERING_CHECK_SCENARIOS picks the tests: unset or `light` for the light
 * tests that pull requests run, `all` for every test of the page (weekly), or
 * a comma list of test ids.
 */
const PAGE = 'renderingCheck.html';
const LIGHT = ['selfTest', 'ctMpr', 'petCtFusion'];
const asked = process.env.RENDERING_CHECK_SCENARIOS || 'light';
const everyTest = asked === 'all';

// Fixed inputs: one window size and pixel ratio, a fresh browser context, the
// page's default options (the GPU, 2D textures) and the tests named in the
// address, so nothing depends on the device detection of the page.
test.use({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  acceptDownloads: true,
});

test(`the rendering check renders ${everyTest ? 'every test' : `the ${asked} tests`} and saves a zip that holds what its report names`, async ({
  page,
}, testInfo) => {
  test.setTimeout((everyTest ? 75 : 10) * 60 * 1000);

  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console: ${message.text().slice(0, 300)}`);
    }
  });

  // The check page lists every test in the order that numbers them in the
  // summary and in the folders of the pictures.
  await page.goto(PAGE);
  await page.waitForSelector('tr[id^="rc-row-"]');
  const order = await page.$$eval('tr[id^="rc-row-"]', (rows) =>
    rows.map((row) => row.id.replace('rc-row-', ''))
  );
  const scenarios = everyTest
    ? order
    : asked === 'light'
      ? LIGHT
      : asked.split(',');

  expect(order, 'the page lists the tests to run').toEqual(
    expect.arrayContaining(scenarios)
  );

  // A test tab that dies ends no test, so stop at once instead of waiting.
  const crashed = new Promise<never>((_, reject) =>
    page.once('crash', () => reject(new Error('The page crashed.')))
  );
  const started = Date.now();

  crashed.catch(() => undefined);
  await page.goto(`${PAGE}?auto=1&scenarios=${scenarios.join(',')}`);
  await Promise.race([
    page.waitForURL(
      (url) =>
        url.searchParams.get('finished') === '1' &&
        !url.searchParams.has('scenario'),
      { timeout: 0 }
    ),
    crashed,
  ]);
  await page.waitForFunction(
    () => document.body.dataset.renderingCheck === 'done'
  );
  testInfo.annotations.push({
    type: 'run time',
    description: `${scenarios.length} tests in ${Math.round((Date.now() - started) / 1000)} s`,
  });

  // What the user sees on the check page.
  for (const id of scenarios) {
    await expect(
      page.locator(`#rc-row-${id} .rc-chip`),
      `the check page's status of ${id}`
    ).toHaveText('Rendered');
  }

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#rc-download'),
  ]);
  const zipPath = testInfo.outputPath(download.suggestedFilename());

  await download.saveAs(zipPath);
  await testInfo.attach('report zip', {
    path: zipPath,
    contentType: 'application/zip',
  });
  await expect(page.locator('#rc-download-note')).toContainText(
    download.suggestedFilename()
  );

  const { report, summary, pictures, problems } = checkReportZip(
    readFileSync(zipPath),
    order
  );

  await testInfo.attach('summary.txt', {
    body: summary,
    contentType: 'text/plain',
  });

  if (errors.length) {
    await testInfo.attach('errors', {
      body: errors.join('\n'),
      contentType: 'text/plain',
    });
  }

  expect(download.suggestedFilename()).toMatch(
    /^cornerstone-rendering-check-\d{4}-\d\d-\d\d-[\w.-]+-[0-9a-f]{12}\.zip$/
  );
  expect(problems, 'what is wrong with the zip').toEqual([]);
  expect(
    report.scenarios.map(
      ({ scenarioId, status, reason }) =>
        `${scenarioId}: ${status}${reason ? ` (${reason})` : ''}`
    ),
    'the verdict of each test in report.json'
  ).toEqual(scenarios.map((id) => `${id}: rendered`));
  expect(pictures, 'pictures in the zip').toBeGreaterThan(0);
});
