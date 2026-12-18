// Run only from the reviewed workflow checkout. No third-party modules,
// package manager, shell expansion or evaluation of the candidate's JS here.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { syntheticCheckCount } from './checks.mjs';
import {
  advisoryCases,
  capacity,
  category,
  devicePlan,
} from './devicePlan.mjs';
import { runCase, saveReport, serve } from './harness.mjs';

const {
  BROWSERSTACK_ACCESS_KEY: key,
  BROWSERSTACK_USERNAME: user,
  TEST_SHA: sha,
} = process.env;
if (!key || !user || !/^[a-f0-9]{40}$/.test(sha))
  throw Error('Missing device credentials or revision');
const identifier = 'cs3d-' + randomUUID();
const host = 'bs-local.com';
const port = 39625;
const origin = `http://${host}:${port}`;
const api = 'https://api.browserstack.com/automate/';
const hub = 'https://hub-cloud.browserstack.com/wd/hub/session';

async function request(url, method = 'GET', body) {
  const res = await fetch(url, {
    method,
    redirect: 'error',
    headers: {
      Authorization:
        'Basic ' + Buffer.from(user + ':' + key).toString('base64'),
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(url === hub ? 115000 : 45000),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw Error('WebDriver or account service unavailable');
  const reply = await res.json();
  if (reply.value?.error || reply.status > 0)
    throw Error('Invalid device response');
  return reply.value ?? reply;
}
function tunnel(mode) {
  try {
    execFileSync(
      join(process.env.RUNNER_TEMP, 'BrowserStackLocal'),
      [
        '--key',
        key,
        '--only-automate',
        '--local-identifier',
        identifier,
        '--only',
        `${host},${port},0`,
        '--daemon',
        mode,
      ],
      { stdio: 'ignore', timeout: 40000 }
    );
  } catch {
    // Child process errors contain the command line, including the key.
    throw Error('Device tunnel ' + mode + ' failed');
  }
}

async function run(server, target) {
  const { id, device, osVersion, browser, tablet, cases } = target;
  const dir = join('captures', id);
  const start = performance.now();
  let session;
  try {
    if (!device || !capacity(await request(api + 'plan.json')))
      throw Error('Unavailable');
    const allocation = await request(hub, 'POST', {
      capabilities: {
        alwaysMatch: {
          browserName: browser,
          'bstack:options': {
            deviceName: device,
            osVersion,
            realMobile: 'true',
            local: 'true',
            localIdentifier: identifier,
            projectName: 'Cornerstone3D',
            buildName: sha,
            sessionName: id + ' display',
            networkLogs: false,
            idleTimeout: 180,
          },
        },
      },
    });
    if (!allocation.sessionId) throw Error('No session');
    session = hub + '/' + encodeURIComponent(allocation.sessionId);
    const details = {
      device,
      osVersion,
      browser,
      browserVersion: allocation.capabilities?.browserVersion,
    };
    for (const name of cases) {
      const advisory = advisoryCases.has(name);
      if (advisory && !server.serves(name)) {
        console.log(id, name, 'not in this build (advisory)');
        continue;
      }
      let result;
      try {
        result = await runCase(server, {
          name,
          dir: join(dir, name),
          origin,
          device: details,
          tablet,
          open: (url) => request(session + '/url', 'POST', { url }),
        });
      } catch (e) {
        if (!advisory) throw e;
        console.log(id, name, category(e), '(advisory)');
        continue;
      }
      const bad =
        !result.gpu ||
        result.dpr < 2 ||
        result.errors?.length ||
        (name === 'synthetic' &&
          (!result.touch || result.results?.length !== syntheticCheckCount));
      console.log(
        id,
        name,
        Math.round(performance.now() - start),
        bad ? 'rendering failed' : 'captured',
        advisory ? '(advisory)' : ''
      );
      if (bad && !advisory) process.exitCode = 1;
    }
  } catch (e) {
    const status = category(e);
    console.log(id, status);
    saveReport(join(dir, 'session'), {
      sha,
      device,
      osVersion,
      browser,
      status,
      elapsed: Math.round(performance.now() - start),
    });
    process.exitCode = 1;
  } finally {
    if (session)
      await request(session, 'DELETE').catch(() => {
        console.warn(id, 'session cleanup failed');
        process.exitCode = 1;
      });
  }
}

const server = await serve('mobile-dist', port);
let started = false;
try {
  const devices = await request(api + 'browsers.json');
  const targets = devicePlan(devices, process.argv[2] === 'extended');
  if (!capacity(await request(api + 'plan.json')))
    throw Error('No free Automate slot');
  tunnel('start');
  started = true;
  for (const target of targets) await run(server, target);
} catch {
  saveReport('captures/service/session', { sha, status: 'unavailable' });
  console.log('Device service or capacity unavailable');
  process.exitCode = 1;
} finally {
  server.close();
  if (started) tunnel('stop');
}
