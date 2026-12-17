import type { Page } from '@playwright/test';
import rendererHash from '../../packages/core/src/utilities/fnv1aHash';

/** Start from the capability probe produced by this build and browser.
 * Simulate a missing format without losing the device's other settings. */
export async function overrideTextureFormats(
  page: Page,
  renderer: string,
  formats: Record<string, boolean>
) {
  const key = 'cornerstone3D.renderingCapabilities.' + rendererHash(renderer);
  const saved = await page.evaluate(
    ({ key, renderer, formats }) => {
      const original = localStorage.getItem(key);
      const profile = JSON.parse(original);
      if (profile?.renderer !== renderer || !profile.formats) {
        throw new Error(
          'Run the rendering probe before overriding texture formats'
        );
      }
      Object.assign(profile.formats, formats);
      localStorage.setItem(key, JSON.stringify(profile));
      return original;
    },
    { key, renderer, formats }
  );
  return () =>
    page.evaluate(({ key, saved }) => localStorage.setItem(key, saved), {
      key,
      saved,
    });
}
