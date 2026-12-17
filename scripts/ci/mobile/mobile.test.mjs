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
import { caseUrl, runCase, serve } from './harness.mjs';
import { capacity, category, devicePlan } from './devicePlan.mjs';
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
  assert.deepEqual(plan[0].cases, ['synthetic', 'auto']);
  assert.equal(caseUrl('auto', false), '/ct/index.html?texture=auto');
  const tablet = devicePlan(devices, true).find((t) => t.tablet);
  assert.equal(tablet.device, 'iPad Pro 11');
  assert.equal(
    caseUrl('3d', tablet.tablet),
    '/ct/index.html?texture=3d&panes=4'
  );
  assert.throws(() => caseUrl('constructor', false));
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
