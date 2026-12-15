import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { devices, headers } from './catalog.mjs';

const localIdentifier =
  'cs3d-' + process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT;
const elapsed = (start) => Math.round(performance.now() - start);
const files = new Map();
for (const name of [
  'index.html',
  ...readdirSync('mobile-dist/assets')
    .filter((x) => x.endsWith('.js'))
    .map((x) => 'assets/' + x),
]) {
  files.set('/' + name, gzipSync(readFileSync('mobile-dist/' + name)));
}
const server = createServer((req, res) => {
  const file = files.get(req.url);
  if (file) console.log('BSSTEP served', req.url, file.length);
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': req.url.endsWith('.js')
      ? 'application/javascript'
      : 'text/html',
    'Content-Encoding': 'gzip',
    'Cache-Control': 'no-store',
  });
  res.end(file);
});
const key = process.env.BROWSERSTACK_ACCESS_KEY;
function tunnel(mode) {
  execFileSync(
    process.env.RUNNER_TEMP + '/BrowserStackLocal',
    [
      '--key',
      key,
      '--only-automate',
      '--local-identifier',
      localIdentifier,
      '--include-hosts',
      'bs-local.com',
      '--daemon',
      mode,
    ],
    { stdio: 'ignore', timeout: 40000 }
  );
}
async function command(method, path, body, timeout = 20000) {
  const response = await fetch(
    'https://hub-cloud.browserstack.com/wd/hub/session' + path,
    {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    }
  );
  const raw = await response.text();
  let reply;
  try {
    reply = JSON.parse(raw);
  } catch {
    reply = { message: raw };
  }
  const value = reply.value;
  if (!response.ok || value?.error || reply.status > 0) {
    const reason = String(
      value?.message ||
        reply.message ||
        (typeof value === 'string' ? value : '')
    );
    const category =
      reason.match(
        /BROWSERSTACK_[A-Z_]+|not available|not supported|not enabled|not subscribed|invalid device|invalid os|invalid version|local testing|local connection|invalid session|unauthorized|authentication|invalid argument|session not created|invalid parameter|invalid capability|not allowed|upgrade|trial|parallels|invalid capabilities|invalid browser|not authorized|timed out/i
      )?.[0] || 'WebDriver error';
    throw Error(response.status + ' ' + category);
  }
  return value;
}
const targets = [/iPhone 16$/, /Pixel 9$/, /Galaxy S24$/];
async function run(pattern) {
  const device = devices
    .filter(
      (d) =>
        pattern.test(d.device) &&
        (/iPad|iPhone/.test(d.device) || parseFloat(d.os_version) === 16)
    )
    .sort((a, b) => parseFloat(b.os_version) - parseFloat(a.os_version))[0];
  if (!device) {
    console.log('BSFAIL missing device', pattern.source);
    return false;
  }
  const { device: name, os_version: osVersion } = device;
  const apple = /iPad|iPhone/.test(name);
  const start = performance.now();
  let session,
    stage = 'request';
  try {
    const result = await command(
      'POST',
      '',
      {
        capabilities: {
          alwaysMatch: {
            browserName: apple ? 'safari' : 'chrome',
            'bstack:options': {
              deviceName: name,
              osVersion,
              realMobile: 'true',
              local: 'true',
              localIdentifier,
              projectName: 'Cornerstone3D',
              buildName: localIdentifier,
              sessionName: name + ' rendering',
              networkLogs: false,
            },
          },
        },
      },
      90000
    );
    if (!result?.sessionId) throw Error('Missing session');
    session = '/' + encodeURIComponent(result.sessionId);
    console.log(
      'BSSTEP',
      name,
      osVersion,
      'allocated ms',
      elapsed(start),
      result.capabilities?.browserName,
      result.capabilities?.browserVersion
    );
    stage = 'navigate';
    await command(
      'POST',
      session + '/url',
      { url: 'http://bs-local.com:39625/index.html' },
      50000
    );
    console.log('BSSTEP', name, 'navigation ms since request', elapsed(start));
    stage = 'results';
    while (elapsed(start) < 155000) {
      const data = await command('POST', session + '/execute/sync', {
        script:
          'return window.mobileSmoke || {state:document.readyState, progress:document.getElementById("progress")?.textContent?.slice(0,60)}',
        args: [],
      });
      if (data?.done) {
        console.log('BSINFO', name, data.renderer, data.agent);
        const passed = data.results.filter((r) => !r.error).length;
        console.log(
          'BSRESULT',
          name,
          osVersion,
          'passed',
          passed,
          '/7',
          'DPR',
          data.dpr,
          'page ms',
          data.ms,
          'total ms',
          elapsed(start)
        );
        for (const { name: testName, ms, error } of data.results)
          console.log('BSCASE', name, testName, ms, error || 'pass');
        const ok = passed === 7 && data.results.length === 7;
        await command('POST', session + '/execute/sync', {
          script:
            'browserstack_executor: ' +
            JSON.stringify({
              action: 'setSessionStatus',
              arguments: {
                status: ok ? 'passed' : 'failed',
                reason: passed + '/7 passed',
              },
            }),
          args: [],
        }).catch(() => {});
        stage = 'screenshots';
        const dir =
          'captures/' +
          (apple ? 'iphone' : name.includes('Pixel') ? 'pixel' : 'samsung');
        mkdirSync(dir, { recursive: true });
        writeFileSync(dir + '/results.json', JSON.stringify(data, null, 2));
        const names = await command('POST', session + '/execute/sync', {
          script: 'return Object.keys(window.shots)',
          args: [],
        });
        for (const key of names) {
          if (
            !/^(vtkFrame|canvasFrame|vtkGpuVolumeSlice|canvasCpuSlice|gpu|cpu)-(before|smooth|outline|restored|preview)$/.test(
              key
            )
          )
            throw Error('Unexpected stage');
          const png = await command('POST', session + '/execute/sync', {
            script: 'return window.shots[arguments[0]]',
            args: [key],
          });
          if (!png?.startsWith('iVBORw0KGgo')) throw Error('Unavailable PNG');
          writeFileSync(dir + '/' + key + '.png', Buffer.from(png, 'base64'));
        }
        console.log('BSSTEP', name, 'screenshots', names.length);
        return ok && names.length > 0;
      }
      if (data?.state === 'complete' && !data.results) {
        console.log('BSFAIL', name, 'page did not initialize', data.progress);
        return false;
      }
      await wait(1200);
    }
    throw Error('Timed out');
  } catch (e) {
    console.log(
      'BSFAIL',
      name,
      stage,
      elapsed(start),
      /^(\d{3} |Missing session|Timed out)/.test(e.message) ? e.message : e.name
    );
    return false;
  } finally {
    if (session)
      await command('DELETE', session, null, 12000).catch(() =>
        console.log('BSFAIL', name, 'cleanup')
      );
  }
}
await new Promise((resolve) => server.listen(39625, '127.0.0.1', resolve));
try {
  const start = performance.now();
  try {
    tunnel('start');
  } catch {
    throw Error('BrowserStack Local did not start');
  }
  console.log('BSSTEP tunnel ms', elapsed(start));
  const passed = await Promise.all(targets.map(run));
  console.log('BSSTEP total ms', elapsed(start));
  if (!passed.every(Boolean)) process.exitCode = 1;
} finally {
  server.close();
  try {
    tunnel('stop');
  } catch {
    console.log('BSFAIL tunnel cleanup');
    process.exitCode = 1;
  }
}
