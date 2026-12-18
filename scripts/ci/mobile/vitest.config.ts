import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { defineBrowserProvider } from '@vitest/browser';
import { defineConfig } from 'vitest/config';
import { _android } from 'playwright';
import base from '../../../vitest.browser.config';

const android = process.env.MOBILE_TARGET === 'android';
const browser = android ? 'chromium' : 'webkit';
const port = 39625;
const provider = defineBrowserProvider({
  name: 'mobile',
  supportedBrowser: [browser],
  options: {},
  providerFactory() {
    let phone, context;
    return {
      name: 'mobile',
      supportsParallelism: false,
      getCommandsContext: () => ({}),
      async openPage(_session: string, target: string) {
        const url = new URL(target);
        if (
          url.protocol !== 'http:' ||
          !['localhost', '127.0.0.1'].includes(url.hostname) ||
          Number(url.port) !== port
        ) {
          throw Error('Expected the local Vitest server');
        }
        url.hostname = '127.0.0.1';
        const id = process.env.MOBILE_DEVICE;
        if (!android) {
          if (!id || !/^[a-f0-9-]{36}$/i.test(id))
            throw Error('Expected a simulator ID');
          execFileSync('xcrun', ['simctl', 'openurl', id, url.href], {
            timeout: 40000,
          });
          return;
        }
        if (!id || !/^emulator-\d+$/.test(id))
          throw Error('Expected an emulator ID');
        const adbPort = Number(process.env.ANDROID_ADB_SERVER_PORT || 5037);
        execFileSync(
          'adb',
          [
            '-P',
            String(adbPort),
            '-s',
            id,
            'reverse',
            'tcp:' + port,
            'tcp:' + port,
          ],
          { timeout: 15000 }
        );
        if (!phone) {
          const devices = await _android.devices({
            host: '127.0.0.1',
            port: adbPort,
            omitDriverInstall: true,
          });
          phone = devices.find((d) => d.serial() === id);
          if (!phone) throw Error('Emulator unavailable');
          phone.setDefaultTimeout(45000);
          context = await phone.launchBrowser({
            args: ['--no-first-run', '--disable-background-networking'],
          });
        }
        const page = context.pages()[0] || (await context.newPage());
        await page.goto(url.href, {
          waitUntil: 'domcontentloaded',
          timeout: 40000,
        });
      },
      async close() {
        try {
          await context?.close();
        } finally {
          await phone?.close();
        }
      },
    };
  },
});
export default defineConfig({
  ...base,
  // The CI checkout has no dist folders. Resolve all four workspaces from source.
  resolve: {
    ...base.resolve,
    alias: {
      ...base.resolve.alias,
      '@cornerstonejs/metadata': resolve('packages/metadata/src'),
      '@cornerstonejs/utils': resolve('packages/utils/src'),
    },
  },
  test: {
    ...base.test,
    include: [
      'tests/vitest-browser/viewportDisplayExample.browser.test.ts',
      'tests/vitest-browser/smoothEdges.browser.test.ts',
    ],
    setupFiles: ['./scripts/ci/mobile/check-browser.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    browser: {
      ...base.test.browser,
      api: { host: '127.0.0.1', port, strictPort: true },
      provider,
      headless: true,
      screenshotFailures: false,
      instances: [{ browser }],
    },
  },
});
