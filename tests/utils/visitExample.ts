import type { Page } from '@playwright/test';
import {
  expectPlanarLayersDrawOnCpu,
  failOnPageErrors,
  validateCompatibilityRuntime,
} from './compatibilityMode';
import { getForcedTextureMode, setForcedTextureMode } from './createExampleUrl';
import { waitForViewportsRendered } from './waitForViewportsRendered';

function shouldForceCpuRendering() {
  return process.env.PLAYWRIGHT_FORCE_CPU_RENDERING === 'true';
}

async function waitForExamplePage(
  page: Page,
  waitForNetwork: boolean,
  waitForDom: boolean
) {
  await page.waitForSelector('div#content', { timeout: 30000 });

  if (waitForNetwork) {
    try {
      await page.waitForLoadState('networkidle', {
        timeout: 1000,
      });
    } catch {
      // Some examples keep enough background work active that waiting for
      // network idle becomes a source of beforeEach timeouts in Playwright.
    }
  }

  if (waitForDom) {
    await page.waitForLoadState('domcontentloaded');
  }
}

/**
 * Visit the example page
 * @param page - The page to visit
 * @param title - The title of the example page
 */
export const visitExample = async (
  page: Page,
  title: string,
  {
    delay = 0,
    waitForNetwork = true,
    waitForDom = true,
    readySelector,
  }: {
    delay?: number;
    waitForNetwork?: boolean;
    waitForDom?: boolean;
    /** For examples that start empty and render only after user input. */
    readySelector?: string;
  } = {}
) => {
  // Size to a constant size to prevent scroll into view changes
  // which can trigger renderingEngine.resize() and move the image on capture.
  const currentViewport = page.viewportSize();
  const isLikelyDesktop = !currentViewport || currentViewport.width >= 800;

  if (isLikelyDesktop) {
    await page.setViewportSize({ width: 1280, height: 720 });
  }

  failOnPageErrors(page, title);

  await page.goto('/');
  if (waitForNetwork) {
    try {
      await page.waitForLoadState('networkidle', {
        timeout: 1000,
      });
    } catch {
      // Avoid turning a best-effort idle check into a hard blocker for test setup.
    }
  }
  if (waitForDom) {
    await page.waitForLoadState('domcontentloaded');
  }

  const href = await page.evaluate((requestedTitle) => {
    const normalizedTitle = requestedTitle.toLowerCase();
    const links = Array.from(document.querySelectorAll('a[href]'));

    const getNormalizedHrefName = (hrefValue: string) => {
      const url = new URL(hrefValue, window.location.href);
      const basename = url.pathname.split('/').pop() ?? '';
      return basename.replace(/\.html$/, '').toLowerCase();
    };

    const exactHrefLink = links.find((link) => {
      const hrefValue = link.getAttribute('href');
      return hrefValue
        ? getNormalizedHrefName(hrefValue) === normalizedTitle
        : false;
    });

    if (exactHrefLink) {
      return exactHrefLink.getAttribute('href');
    }

    const exactTextLink = links.find(
      (link) => link.textContent?.trim().toLowerCase() === normalizedTitle
    );

    return exactTextLink?.getAttribute('href') ?? null;
  }, title);

  if (href) {
    const exampleUrl = new URL(href, page.url());

    if (shouldForceCpuRendering()) {
      exampleUrl.searchParams.set('cpu', '1');
    }

    setForcedTextureMode(exampleUrl);

    await page.goto(exampleUrl.toString());
  } else {
    const link = page.locator(`a:has-text("${title}")`).first();
    await link.click();

    if (shouldForceCpuRendering() || getForcedTextureMode() !== undefined) {
      const exampleUrl = new URL(page.url());

      if (shouldForceCpuRendering()) {
        exampleUrl.searchParams.set('cpu', '1');
      }

      setForcedTextureMode(exampleUrl);

      await page.goto(exampleUrl.toString());
    }
  }

  await waitForExamplePage(page, waitForNetwork, waitForDom);
  if (readySelector) {
    await page.waitForSelector(readySelector, { timeout: 30000 });
  }
  await validateCompatibilityRuntime(page, title);

  // Wait for the example's own initialization to finish rendering before a test
  // interacts. Examples set up asynchronously (e.g. setDisplaySets and
  // setDisplaySetAppearance before render). the DOM-ready signals above fire
  // well before that, so on slow/self-hosted runners a test could act before
  // the example's setup completed and the late setup would clobber it (seen as
  // the VOI reverting to the image's stored window). Best-effort: a timeout
  // just falls through to the prior behavior rather than failing setup.
  if (!readySelector) {
    try {
      await waitForViewportsRendered(page, { timeout: 15000, quietMs: 500 });
    } catch {
      // Non-cornerstone example or a viewport that never reports rendered —
      // proceed without blocking test setup.
    }
  }

  await expectPlanarLayersDrawOnCpu(page, title);

  await page.waitForTimeout(delay);
};
