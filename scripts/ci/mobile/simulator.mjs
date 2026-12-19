import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { advisoryCases } from './devicePlan.mjs';
import { serve, runCase } from './harness.mjs';

const [id, root = 'mobile-dist', output = 'captures/simulator', ...selected] =
  process.argv.slice(2);
const android = /^emulator-[0-9]{4}$/.test(id);
if (!android && !/^[a-f0-9-]{36}$/i.test(id))
  throw Error('Pass a booted simulator ID or emulator serial');
const server = await serve(root);
const port = server.address().port;
const adb = (...args) =>
  execFileSync('adb', ['-s', id, ...args], { timeout: 15000 });
const reverse = 'tcp:' + port;
let device, browser;
try {
  let open;
  if (android) {
    const { _android } = await import('@playwright/test');
    [device] = await _android
      .devices({ omitDriverInstall: true })
      .then((devices) => devices.filter((d) => d.serial() === id));
    if (!device) throw Error('Emulator is not booted');
    adb('reverse', reverse, reverse);
    device.setDefaultTimeout(45000);
    browser = await device.launchBrowser({
      timeout: 40000,
      args: ['--no-first-run', '--disable-background-networking'],
    });
    const page = browser.pages()[0] ?? (await browser.newPage());
    page.on('pageerror', (e) => console.error(e.message));
    open = (url) =>
      page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
  } else {
    open = (url) =>
      execFileSync('xcrun', ['simctl', 'openurl', id, url], { timeout: 40000 });
  }
  for (const name of selected.length ? selected : ['synthetic', 'auto']) {
    const advisory = advisoryCases.has(name);
    let result;
    try {
      result = await runCase(server, {
        name,
        tablet: process.env.CS_TABLET === '1',
        dir: join(output, name),
        origin: 'http://127.0.0.1:' + port,
        open,
        timeout: 90000,
      });
    } catch (e) {
      if (!advisory) throw e;
      console.log(name, e.name, '(advisory)');
      continue;
    }
    console.log(
      name,
      result.dpr,
      result.ua,
      result.gpu,
      result.ms,
      result.errors
    );
    if (
      !advisory &&
      (!result.gpu ||
        result.dpr < 2 ||
        result.errors.length ||
        (name === 'synthetic' && !result.touch))
    )
      process.exitCode = 1;
  }
} finally {
  server.close();
  if (device) {
    // launchBrowser starts a dedicated Chrome process in this emulator.
    // A page with a pending upload can leave the Android debugging socket
    // open even after device.close(). Stop that process before disconnecting.
    try {
      if (browser) adb('shell', 'am', 'force-stop', 'com.android.chrome');
    } finally {
      try {
        adb('reverse', '--remove', reverse);
      } finally {
        await device.close();
      }
    }
  }
}
