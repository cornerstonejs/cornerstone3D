import { build } from 'vite';
import { chromium, webkit } from '@playwright/test';
import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { cpus, arch, platform } from 'node:os';
import assert from 'node:assert/strict';

const root = dirname(fileURLToPath(import.meta.url));
const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    ct: { type: 'string' },
    pet: { type: 'string' },
    out: { type: 'string' },
    browser: { type: 'string', default: 'chromium' },
    type: { type: 'string' },
    samples: { type: 'string', default: '21' },
    'warmup-ms': { type: 'string', default: '150' },
    'batch-ms': { type: 'string' },
    baseline: { type: 'string' },
    'no-fallback': { type: 'boolean' },
    profile: { type: 'string' },
  },
});
assert.ok(!(args.pet && args.ct), 'Use one volume per run');
const type = args.type ?? (args.pet ? 'f32' : 'i16');
assert.ok(!args.pet || type === 'f32', 'PET input already has type f32');
const samples = Number(args.samples);
const warmupMs = Number(args['warmup-ms']);
const batchMs = Number(
  args['batch-ms'] ?? (args.browser === 'webkit' ? 12 : 3)
);
assert.ok(
  Number.isFinite(batchMs) && batchMs > 0,
  '--batch-ms must be positive'
);
assert.ok(
  Number.isFinite(warmupMs) && warmupMs >= 0,
  '--warmup-ms must be nonnegative'
);
assert.ok(
  Number.isInteger(samples) && samples > 0,
  '--samples must be a positive integer'
);
assert.ok(
  ['i16', 'u16', 'f32'].includes(type),
  '--type must be i16, u16 or f32'
);
assert.ok(
  ['chromium', 'chrome', 'webkit'].includes(args.browser),
  '--browser must be chromium, chrome or webkit'
);
assert.ok(
  !(args.profile && args.browser === 'webkit'),
  'CPU profiles require Chrome or Chromium'
);
const file = args.pet ?? args.ct;
const raw = file ? readFileSync(file) : undefined;
if (raw)
  assert.equal(raw.length, (args.pet ? 128 * 128 * 4 : 512 * 512 * 2) * 135);
const hash = (b) => createHash('sha256').update(b).digest('hex');

async function bundle(src) {
  const result = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    resolve: { alias: { '@core': src } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      lib: {
        entry: resolve(root, 'cases.js'),
        formats: ['iife'],
        name: 'reslice',
      },
      target: 'es2022',
      write: false,
      minify: false,
    },
  });
  const { code } = (Array.isArray(result) ? result[0] : result).output[0];
  return code;
}

const code = await bundle(resolve(root, '../../../src'));
const engines = { chromium, webkit, chrome: chromium };
const browser = await engines[args.browser].launch(
  args.browser === 'chrome' ? { channel: 'chrome' } : {}
);
const results = {
  browser: args.browser + ' ' + browser.version(),
  cpu: cpus()[0].model,
  os: platform() + ' ' + arch(),
  type,
  dataset: args.pet ? 'pet' : args.ct ? 'ct' : 'phantom',
  input: raw ? hash(raw) : 'seed-42',
  samples,
  warmupMs,
  batchMs,
  builds: {},
  cases: {},
};
const pages = {};
const errors = [];
async function open(key, js, simd) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // The JS control loads the same bundle. The browser refuses only the
  // WebAssembly compilation, just as it would on a site with a strict CSP.
  const headers = {
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'" +
      (simd ? " 'wasm-unsafe-eval'" : ''),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  };
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/')
      return route.fulfill({
        headers,
        contentType: 'text/html; charset=utf-8',
        body: '<script src="/bench.js"></script>',
      });
    if (path === '/bench.js')
      return route.fulfill({
        contentType: 'text/javascript; charset=utf-8',
        body: js,
      });
    if (path === '/volume' && raw)
      return route.fulfill({
        contentType: 'application/octet-stream',
        body: raw,
      });
    return route.abort();
  });
  await page.goto('https://reslice.test/');
  const { cases, ...info } = await page.evaluate((opts) => reslice.init(opts), {
    raw: !!raw,
    type,
    pet: !!args.pet,
  });
  assert.equal(
    info.simd,
    simd,
    key + ' did not use the requested browser policy'
  );
  pages[key] = page;
  results.builds[key] = { ...info, sha256: hash(js) };
  return cases;
}
const time = (page, count, offset = 0) =>
  page.evaluate((p) => reslice.measure(p), { count, offset });
const quantile = (xs, p) =>
  [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
async function profile(page, name, p50) {
  const client = await page.context().newCDPSession(page);
  await client.send('Profiler.enable');
  await client.send('Profiler.setSamplingInterval', { interval: 100 });
  await client.send('Profiler.start');
  await time(page, Math.max(7, Math.ceil(650 / p50)));
  const { profile } = await client.send('Profiler.stop');
  await client.detach();
  mkdirSync(args.profile, { recursive: true });
  writeFileSync(
    resolve(args.profile, name + '.cpuprofile'),
    JSON.stringify(profile)
  );
}
try {
  const names = await open('wasm', code, true);
  if (args.baseline)
    await open(
      'baseline',
      await bundle(resolve(args.baseline, 'packages/core/src')),
      true
    );
  if (!args['no-fallback']) await open('js', code, false);
  const keys = Object.keys(pages);
  console.log(results.browser, results.cpu, results.type, results.input);
  console.log(
    'Median / p95 milliseconds per call across',
    samples,
    keys.length > 1
      ? 'batches. Output equality checked before timing.'
      : 'batches. Single build, no comparison.'
  );
  for (const name of positionals.length ? positionals : names) {
    if (!names.includes(name)) throw Error('Unknown case ' + name);
    const times = {};
    let reference;
    for (const [key, page] of Object.entries(pages)) {
      const spec = await page.evaluate((n) => reslice.prepare(n), name);
      if (reference)
        assert.deepEqual(spec, reference, name + ' output differs for ' + key);
      else reference = spec;
      const warmup = await page.evaluate((ms) => reslice.warmup(ms), warmupMs);
      times[key] = { warmup, ms: [] };
    }
    // Use identical batch sizes and scroll positions on all paths. Amortize
    // the timer resolution, especially on WebKit, for submillisecond slices.
    const fastest = Math.min(
      ...Object.values(times).map(({ warmup }) => warmup.ms / warmup.count)
    );
    // A 128 × 128 PET range scan takes only a few microseconds. Allow
    // enough calls for a useful interval, but keep the batch small when
    // a zero-duration warmup finished within a single clock tick.
    const count =
      fastest > 0
        ? Math.min(32768, Math.max(1, Math.ceil(batchMs / fastest)))
        : 1024;
    // Rotate the starting engine to distribute drift across the comparison.
    for (let r = 0; r < samples; r++) {
      for (let n = 0; n < keys.length; n++) {
        const key = keys[(n + r) % keys.length];
        times[key].ms.push(
          (await time(pages[key], count, r % reference.checks.length)) / count
        );
      }
    }
    for (const entry of Object.values(times)) {
      entry.p50 = quantile(entry.ms, 0.5);
      entry.p95 = quantile(entry.ms, 0.95);
    }
    assert.deepEqual(errors, []);
    results.cases[name] = { ...reference, count, times };
    const stats = keys.map(
      (k) =>
        k +
        ' ' +
        times[k].p50.toFixed(3) +
        '/' +
        times[k].p95.toFixed(3) +
        ' ms'
    );
    console.log(
      name,
      reference.width + 'x' + reference.height + 'x' + reference.layers,
      ...stats
    );
    if (args.profile) await profile(pages.wasm, name, times.wasm.p50);
  }
  // A JIT tier change during measurement can put two builds on opposite
  // sides of the median. Compare complete rotations without dropping data.
  for (const [name, { checks, times }] of Object.entries(results.cases)) {
    if (samples < 2 * checks.length) continue;
    for (const [key, { ms }] of Object.entries(times)) {
      const first = quantile(ms.slice(0, checks.length), 0.5);
      const last = quantile(ms.slice(-checks.length), 0.5);
      if (Math.max(first, last) > 1.5 * Math.min(first, last)) {
        console.warn(
          name,
          key,
          'median shifted from',
          first.toFixed(3),
          'to',
          last.toFixed(3),
          'ms. Repeat with a longer --warmup-ms.'
        );
      }
    }
  }
  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, JSON.stringify(results, null, 2) + '\n');
  }
} finally {
  await browser.close();
}
