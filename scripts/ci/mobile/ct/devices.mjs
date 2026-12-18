import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { devices, headers } from '../catalog.mjs';

const localIdentifier =
  'cs3d-' + process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT;
const elapsed = (start) => Math.round(performance.now() - start);
const files = new Map();

const sessions = new Map();
for (const v of ['v5', 'v6']) {
  const root = 'mobile-dist/' + v;
  for (const path of [
    'index.html',
    ...readdirSync(root + '/assets')
      .filter((x) => x.endsWith('.js'))
      .map((x) => 'assets/' + x),
  ]) {
    files.set('/' + v + '/' + path, gzipSync(readFileSync(root + '/' + path)));
  }
}
for (const path of ['ct.bin', 'mask.bin'])
  files.set(
    '/' + path,
    gzipSync(readFileSync('mobile-dist/' + path), { level: 2 })
  );
const server = createServer(async (req, res) => {
  const url = req.url.split(/[?#]/)[0];
  if (req.method === 'POST') {
    const matched =
      /^\/frame\/([a-f0-9]{32})\/(v[56])\/(ct|plain|fill|reference|outline|smooth|before|preview|accepted|undo|restored|sagittal|sagittalCT)$/.exec(
        url
      );
    const dir = matched && sessions.get(matched[1]);
    if (!dir) {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 6000000) throw Error();
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      if (data.readUInt32BE(0) !== 0x89504e47) throw Error();
      writeFileSync(dir + '/' + matched[2] + '/' + matched[3] + '.png', data);
      res.writeHead(204).end();
    } catch {
      res.writeHead(400).end();
    }
    return;
  }
  const file = files.get(url);
  if (file) console.log('BSSTEP served', url, file.length);
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': url.endsWith('.js')
      ? 'application/javascript'
      : url.endsWith('.bin')
        ? 'application/octet-stream'
        : 'text/html',
    'Content-Encoding': 'gzip',
    'Cache-Control': 'private, max-age=600',
    'Content-Length': file.length,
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

const cheap = [
  /Galaxy A[01]/i,
  /Moto G/i,
  /Redmi [0-9]/i,
  /Galaxy A2/i,
  /Redmi/i,
  /Galaxy [AM]3/i,
  /Realme/i,
  /OnePlus Nord/i,
  /Galaxy A5/i,
  /OnePlus Nord/i,
  /Galaxy F[0-9]/i,
  /Nokia/i,
  /Pixel [67]a/i,
];
const candidates = devices.filter(
  (d) =>
    cheap.some((re) => re.test(d.device)) &&
    parseFloat(d.os_version) >= 11 &&
    parseFloat(d.os_version) <= 16
);
console.log(
  'BSSTEP Android choices',
  [...new Set(candidates.map((d) => d.device))].join(', ')
);

const targets = [
  ['iphone', /iPhone 16$/],
  ['ipad', /iPad Pro/],
  ['pixel', /Pixel 9$/],
  ['samsung', /Galaxy S24$/],
  ['m32', /Galaxy M32/],
];
async function run([id, pattern]) {
  const device = (id === 'm32' ? candidates : devices)
    .filter(
      (d) =>
        pattern?.test(d.device) &&
        (id === 'm32' ||
          /iPad|iPhone/.test(d.device) ||
          parseFloat(d.os_version) === 16)
    )
    .sort((a, b) => parseFloat(b.os_version) - parseFloat(a.os_version))[0];
  if (!device) {
    console.log('BSFAIL missing device', id);
    return false;
  }
  const dir = 'captures/' + id;
  const tag = crypto.randomUUID().replaceAll('-', '');
  sessions.set(tag, dir);
  for (const version of ['v6', 'v5'])
    mkdirSync(dir + '/' + version, { recursive: true });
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
              sessionName: name + ' NLST CT',
              networkLogs: false,
            },
          },
        },
      },
      115000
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

    let success = true;
    for (const version of ['v6', 'v5']) {
      const since = performance.now();
      const page = '/' + id + '-' + version + '.html';
      const html = readFileSync(
        'mobile-dist/' + version + '/index.html',
        'utf8'
      );
      files.set(
        page,
        gzipSync(
          html.replace(
            '<!doctype html>',
            '<!doctype html><script>window.captureId="' +
              tag +
              '";window.addEventListener("error",e=>{window.pageError=String(e.message||"module").slice(0,100)},true)</script>'
          )
        )
      );
      stage = version + ' load';
      await command(
        'POST',
        session + '/url',
        { url: 'http://bs-local.com:39625' + page },
        55000
      );
      let complete = false;
      while (elapsed(since) < 65000) {
        const data = await command(
          'POST',
          session + '/execute/sync',
          {
            script:
              'return window.mobileSmoke || {stage:document.readyState,issue:window.pageError||document.title.slice(0,60), page:!!document.getElementById("status")}',
            args: [],
          },
          30000
        );
        if (
          data?.stage === 'complete' &&
          !data.version &&
          elapsed(since) > 9000
        ) {
          console.log(
            'BSFAIL',
            name,
            version,
            'startup',
            data.page,
            data.issue
          );
          break;
        }
        stage = version + ' ' + data?.stage;
        if (data?.done && data.version === version) {
          const info = { name, osVersion, elapsed: elapsed(since), ...data };
          writeFileSync(
            dir + '/' + version + '/results.json',
            JSON.stringify(info, null, 2)
          );
          const m = data.shots;
          const ok =
            !data.errors.length &&
            m.fill?.colored > 1000 &&
            m.outline?.colored > 80 &&
            m.sagittal?.colored > 1000 &&
            m.reference?.colored === 0 &&
            m.preview?.colored > m.before?.colored &&
            m.accepted?.changed > 0 &&
            m.undo?.changed === m.preview?.changed &&
            (!m.smooth || m.smooth.colored > 1000);
          console.log(
            'BSRESULT',
            name,
            osVersion,
            version,
            'ms',
            info.elapsed,
            'GPU',
            data.gpu,
            'status',
            ok,
            'errors',
            data.errors.join(' ').slice(0, 160)
          );
          console.log(
            'BSSTEP',
            id,
            version,
            Object.entries(m)
              .map(([k, v]) => k + '=' + v.colored)
              .join(' ')
          );
          complete = true;
          success &&= !!ok;
          break;
        }
        await wait(1800);
      }
      if (!complete) {
        success = false;
        console.log('BSFAIL', name, stage, 'timeout');
      }
    }
    await command('POST', session + '/execute/sync', {
      script:
        'browserstack_executor: ' +
        JSON.stringify({
          action: 'setSessionStatus',
          arguments: {
            status: success ? 'passed' : 'failed',
            reason: 'NLST rendering checks',
          },
        }),
      args: [],
    }).catch(() => {});
    return success;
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
    sessions.delete(tag);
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
