import { chromium } from '@playwright/test';
import { join } from 'node:path';
import { serve, runCase, cases } from './harness.mjs';
const [
  root = 'mobile-dist',
  output = 'captures/desktop',
  scale = '1',
  panes = '4',
  ...selected
] = process.argv.slice(2);
const tablet = panes === '4';
const server = await serve(root);
try {
  const browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
  });
  try {
    const names = selected.length
      ? selected
      : Object.keys(cases).filter((name) => server.serves(name));
    for (const name of names) {
      const page = await browser.newPage({
        deviceScaleFactor: Number(scale),
        viewport: { width: tablet ? 1050 : 390, height: 900 },
        hasTouch: true,
        isMobile: true,
      });
      page.on('pageerror', (e) => {
        console.error(e.message);
        process.exitCode = 1;
      });
      try {
        const r = await runCase(server, {
          dir: join(output, name),
          name,
          tablet,
          origin: 'http://127.0.0.1:' + server.address().port,
          open: (url) => page.goto(url, { waitUntil: 'domcontentloaded' }),
        });
        console.log(name, r.ms, r.dpr, r.gpu, r.errors);
        if (r.errors.length) process.exitCode = 1;
      } catch (e) {
        console.error(e);
        process.exitCode = 1;
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  server.close();
}
