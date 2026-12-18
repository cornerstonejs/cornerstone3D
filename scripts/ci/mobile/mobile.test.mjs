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
import { caseUrl, reportVersion, runCase, serve } from './harness.mjs';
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
    fetch(origin + '/capture/' + new URL(url).hash.slice(1) + '/' + key, {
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
    const token = new URL(url).hash.slice(1);
    const post = (k, body) =>
      fetch(origin + '/capture/' + token + '/' + k, { method: 'POST', body });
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
