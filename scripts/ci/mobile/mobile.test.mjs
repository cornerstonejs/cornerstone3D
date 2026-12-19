import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import {
  captureUrl,
  cases,
  caseUrl,
  reportVersion,
  runCase,
  serve,
} from './harness.mjs';
import {
  advisoryCases,
  capacity,
  category,
  devicePlan,
} from './devicePlan.mjs';
import { probeVerdict } from './probe/verdict.mjs';
import { score } from './ct/score.mjs';
import { PNG } from 'pngjs';

test('exact phones, a missing model and the four-pane tablet', () => {
  const devices = [
    'Samsung Galaxy S24 Ultra',
    'Google Pixel 9',
    'iPhone 16',
    'iPad Pro 11',
  ].map((device) => ({ device, os_version: '16.0' }));
  devices.push({ device: 'Google Pixel 9', os_version: '15.0' });
  const plan = devicePlan(devices);
  assert.deepEqual(
    plan.map((d) => d.device),
    ['iPhone 16', 'Google Pixel 9', undefined]
  );
  assert.equal(plan[1].osVersion, '16.0');
  assert.ok(plan.every((d) => !d.tablet));
  assert.deepEqual(plan[0].cases, ['probe', 'auto', 'synthetic', 'v5']);
  assert.equal(caseUrl('auto', false), '/ct/index.html?texture=auto');
  const tablet = devicePlan(devices, true).find((t) => t.tablet);
  assert.equal(tablet.device, 'iPad Pro 11');
  assert.deepEqual(tablet.cases, [
    'probe',
    'auto',
    'canvas',
    '2d',
    '3d',
    'synthetic',
    'v5',
  ]);
  assert.equal(
    caseUrl('3d', tablet.tablet),
    '/ct/index.html?texture=3d&panes=4'
  );
  assert.throws(() => caseUrl('constructor', false));
});
test('the 5.29.5 baseline and the probe are separate pages that never fail a run', () => {
  // Only the 6.0 CT page has peer panes on a tablet.
  assert.equal(caseUrl('v5', true), '/v5/ct/index.html');
  assert.equal(caseUrl('probe', true), '/probe/index.html');
  assert.equal(caseUrl('synthetic', true), '/index.html');
  assert.deepEqual(
    ['synthetic', 'auto', 'canvas', 'v5', 'probe'].map(reportVersion),
    ['synthetic', 'ct', 'ct', 'v5', 'probe']
  );
  assert.deepEqual([...advisoryCases].sort(), ['probe', 'v5']);
});
test('a flat grey CT fails the picture check, in 6.0 and in the 5.29.5 baseline', () => {
  // Counting coloured pixels passed this frame: 5.29.5 drew it on the
  // Galaxy S24, masks on grey with no CT.
  const ct = new Int16Array(512 * 512 * 65);
  for (let i = 0; i < ct.length; i++) ct[i] = (i % 1500) - 1000;
  const width = 64;
  const grey = {
    width,
    height: width,
    data: Buffer.alloc(width ** 2 * 4, 170),
  };
  const shot = {
    w: width,
    h: width,
    colored: 0,
    gray: 0,
    changed: 0,
    plan: [],
  };
  const shots = new Proxy({}, { get: () => shot });
  for (const version of ['ct', 'v5']) {
    const { errors } = score(() => grey, ct, new Uint8Array(ct.length), {
      version,
      done: true,
      errors: [],
      shots,
    });
    assert.ok(errors.includes('ct contrast or source mismatch'), version);
    assert.ok(
      errors.includes('sagittalCT contrast or source mismatch'),
      version
    );
  }
});
test('the probe tells padding that is enough from padding that is not', () => {
  const report = (wrong) => ({
    errors: [],
    variants: ['A', 'B', 'C', 'D', 'E'].map((name) => ({
      name,
      ok: !wrong.includes(name),
    })),
  });
  assert.match(probeVerdict(report([])), /reads every vertex/);
  assert.match(
    probeVerdict(report(['A', 'E'])),
    /^A wrong, B right, C right, D right, E wrong: .*padding is enough$/
  );
  assert.match(
    probeVerdict(report(['A', 'B', 'E'])),
    /padding is not enough; the backup fix is needed/
  );
  assert.match(
    probeVerdict(report(['A', 'B', 'C', 'D', 'E'])),
    /neither padding nor the position/
  );
  assert.equal(
    probeVerdict({ errors: ['WebGL 2 unavailable'], variants: [] }),
    'not run: WebGL 2 unavailable'
  );
  assert.equal(probeVerdict({ errors: [], variants: [] }), 'incomplete');
});
test('unknown and exhausted plans do not allocate devices', () => {
  assert.equal(capacity({}), false);
  const plan = {
    parallel_sessions_max_allowed: 2,
    parallel_sessions_running: 2,
  };
  assert.equal(capacity(plan), false);
  assert.equal(capacity({ ...plan, parallel_sessions_running: 1 }), true);
  assert.equal(category(new Error()), 'unavailable');
});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cs3d-mobile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const p of ['ct', 'assets']) mkdirSync(join(root, p));
  for (const p of [
    'index.html',
    'ct/index.html',
    'ct.bin',
    'mask.bin',
    'private.txt',
  ])
    writeFileSync(join(root, p), p);
  return root;
}
// The capture token in the address that runCase opens.
const token = (url) => new URL(url).searchParams.get('capture');
// A GET with the request target exactly as given. fetch() drops a fragment,
// so it cannot send what a device may send.
const get = (port, path) =>
  new Promise((resolve, reject) =>
    request({ host: '127.0.0.1', port, path }, (res) => {
      res.resume();
      resolve(res.statusCode);
    })
      .on('error', reject)
      .end()
  );

test('the capture token goes in the query, so no page address has a fragment', () => {
  const secret = '0123456789abcdef'.repeat(2);
  for (const name of Object.keys(cases))
    for (const tablet of [false, true]) {
      const page = new URL(caseUrl(name, tablet), 'http://bs-local.com:39625');
      const url = new URL(
        captureUrl('http://bs-local.com:39625', name, tablet, secret)
      );
      assert.equal(url.hash, '', name);
      assert.equal(url.pathname, page.pathname, name);
      assert.equal(url.searchParams.get('capture'), secret, name);
      for (const [key, value] of page.searchParams)
        assert.equal(url.searchParams.get(key), value, name);
    }
  assert.equal(
    captureUrl('http://h', 'probe', false, secret),
    'http://h/probe/index.html?capture=' + secret
  );
  assert.equal(
    captureUrl('http://h', '3d', true, secret),
    'http://h/ct/index.html?texture=3d&panes=4&capture=' + secret
  );
});

test('a page address that arrives with its query or fragment is served by its path', async (t) => {
  // On BrowserStack's iPhones /probe/index.html#<token> and
  // /index.html#<token> never ran; /ct/index.html?texture=auto#<token> did.
  const root = fixture(t);
  mkdirSync(join(root, 'probe'));
  writeFileSync(join(root, 'probe/index.html'), 'probe');
  const server = await serve(root);
  t.after(() => server.close());
  const { port } = server.address();
  const secret = 'f'.repeat(32);
  for (const [path, status] of [
    ['/probe/index.html#' + secret, 200],
    ['/index.html#' + secret, 200],
    ['/ct/index.html?texture=auto#' + secret, 200],
    ['/probe/index.html?capture=' + secret, 200],
    ['/private.txt#' + secret, 404],
  ])
    assert.equal(await get(port, path), status, path);
});

test('a case that times out names what the device asked for that the build lacks', async (t) => {
  const root = fixture(t);
  const server = await serve(root);
  t.after(() => server.close());
  const { port } = server.address();
  const origin = 'http://127.0.0.1:' + port;
  const blank = join(root, 'blank');
  await assert.rejects(
    runCase(server, {
      name: 'auto',
      dir: blank,
      origin,
      timeout: 350,
      open: async (url) =>
        assert.equal(await get(port, '/ct/index.html%23' + token(url)), 404),
    }),
    { name: 'TimeoutError' }
  );
  const saved = JSON.parse(readFileSync(join(blank, 'results.json')));
  assert.equal(saved.status, 'timeout');
  assert.deepEqual(saved.refused, ['GET /ct/index.html%23<token>']);
  // A page that reports lists nothing, whatever else the browser asked for.
  const result = await runCase(server, {
    name: 'auto',
    dir: join(root, 'complete'),
    origin,
    open: async (url) => {
      assert.equal(await get(port, '/favicon.ico'), 404);
      const post = (key, body) =>
        fetch(origin + '/capture/' + token(url) + '/' + key, {
          method: 'POST',
          body,
        });
      const report = { version: 'ct', shots: {}, errors: [], done: true };
      assert.equal((await post('report', JSON.stringify(report))).status, 204);
      assert.equal((await post('done', '')).status, 204);
    },
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.refused, undefined);
});

test('a static bundle must not include symlinks', async (t) => {
  const root = fixture(t);
  symlinkSync(join(root, 'private.txt'), join(root, 'assets', 'data.js'));
  await assert.rejects(serve(root), /Invalid mobile asset/);
});

test('a build serves the probe and the 5.29.5 baseline only when it has them', async (t) => {
  const root = fixture(t);
  const without = await serve(root);
  t.after(() => without.close());
  assert.equal(without.serves('auto'), true);
  assert.equal(without.serves('probe'), false);
  assert.equal(without.serves('v5'), false);

  for (const p of ['probe', 'v5/ct', 'v5/assets'])
    mkdirSync(join(root, p), { recursive: true });
  for (const p of [
    'probe/index.html',
    'v5/ct/index.html',
    'v5/assets/index.js',
    'v5/private.txt',
  ])
    writeFileSync(join(root, p), p);
  const server = await serve(root);
  t.after(() => server.close());
  assert.equal(server.serves('probe'), true);
  assert.equal(server.serves('v5'), true);
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (const [path, status] of [
    [caseUrl('v5', true), 200],
    [caseUrl('probe', false), 200],
    ['/v5/assets/index.js', 200],
    ['/v5/private.txt', 404],
  ])
    assert.equal((await fetch(origin + path)).status, status, path);
});

test('each case accepts only the report of its own page', async (t) => {
  const root = fixture(t);
  mkdirSync(join(root, 'probe'));
  writeFileSync(join(root, 'probe/index.html'), 'probe');
  const server = await serve(root);
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (url, key, body) =>
    fetch(origin + '/capture/' + token(url) + '/' + key, {
      method: 'POST',
      body,
    });
  const report = (version) =>
    JSON.stringify({ version, shots: {}, errors: [], done: true });
  // A page posts its report once. Another page's report never completes.
  await assert.rejects(
    runCase(server, {
      name: 'probe',
      dir: join(root, 'wrong-page'),
      origin,
      timeout: 350,
      open: async (url) => {
        assert.equal((await post(url, 'report', report('ct'))).status, 400);
        assert.equal((await post(url, 'done', '')).status, 400);
      },
    }),
    { name: 'TimeoutError' }
  );
  const result = await runCase(server, {
    name: 'probe',
    dir: join(root, 'probe-out'),
    origin,
    open: async (url) => {
      assert.equal((await post(url, 'report', report('probe'))).status, 204);
      assert.equal((await post(url, 'done', '')).status, 204);
    },
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.version, 'probe');
});

test('only the current case can post frames, and a timeout preserves the completed frames', async (t) => {
  const root = fixture(t);
  const server = await serve(root);
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(origin + '/private.txt')).status, 404);
  assert.equal(
    await (await fetch(origin + caseUrl('auto', false))).text(),
    'ct/index.html'
  );
  let last;
  async function upload(url) {
    const post = (k, body) =>
      fetch(origin + '/capture/' + token(url) + '/' + k, {
        method: 'POST',
        body,
      });
    if (last) assert.equal((await last('report', '')).status, 400);
    last = post;
    assert.equal(
      (
        await post(
          'report',
          JSON.stringify({
            shots: { ct: { w: 1, h: 1 } },
            version: 'ct',
            errors: [],
            done: true,
            sha: 'not-the-tested-sha',
          })
        )
      ).status,
      204
    );
    assert.equal((await post('unknown', '')).status, 400);
    const png = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    assert.equal((await post('ct', png)).status, 204);
    assert.equal((await post('ct', png)).status, 400);
  }
  const dir = join(root, 'out');
  const args = { dir, name: 'auto', origin };
  const ok = await runCase(server, {
    ...args,
    open: async (url) => {
      await upload(url);
      await last('done', '');
    },
  });
  assert.equal(ok.status, 'completed');
  assert.notEqual(ok.sha, 'not-the-tested-sha');
  assert.equal((await last('report', '')).status, 404);
  const incomplete = join(root, 'partial');
  await assert.rejects(
    runCase(server, { ...args, dir: incomplete, open: upload, timeout: 350 }),
    { name: 'TimeoutError' }
  );
  assert.equal(
    JSON.parse(readFileSync(join(incomplete, 'results.json'))).status,
    'timeout'
  );
  assert.equal(
    PNG.sync.read(readFileSync(join(incomplete, 'ct.png'))).width,
    1
  );
  const missing = join(root, 'missing');
  await assert.rejects(
    runCase(server, {
      ...args,
      dir: missing,
      open: async () => {
        throw Error('offline');
      },
    }),
    /offline/
  );
  assert.equal(
    JSON.parse(readFileSync(join(missing, 'results.json'))).status,
    'unavailable'
  );
});
