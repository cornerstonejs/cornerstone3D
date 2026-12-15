import { chromium, firefox, webkit } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { cpus, totalmem, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { bundle, serve } from './bundle.mjs';
import { cases, selectCases } from './cases.mjs';
import {
  compareReports,
  issuesFor,
  original,
  prepare,
  sha,
} from './compatibility.mjs';
import { sampleMemory } from './memory.mjs';
import { readReport, saveReport } from './reports.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    quick: { type: 'boolean' },
    full: { type: 'boolean' },
    all: { type: 'boolean' },
    profile: { type: 'boolean' },
    list: { type: 'boolean' },
    reference: { type: 'boolean' },
    json: { type: 'boolean' },
    case: { type: 'string', multiple: true },
    samples: { type: 'string' },
    simd: { type: 'string' },
    output: { type: 'string' },
    compare: { type: 'string' },
  },
});
if (values.list) {
  console.table(
    cases.map(({ path, n, kind }) => ({ path, kind: kind ?? 'ICR', warm: n }))
  );
  process.exit(0);
}
if (positionals.length) values.case = [...(values.case ?? []), ...positionals];
const scenarios = selectCases(values);
if (
  values.simd !== undefined &&
  (!['check', 'off'].includes(values.simd) || values.reference)
) {
  throw new Error('Use --simd check or --simd off with a Cornerstone build');
}
const channel = process.env.POLYSEG_BROWSER_CHANNEL ?? 'chrome';
const engine =
  channel === 'firefox' ? firefox : channel === 'webkit' ? webkit : chromium;
if (
  values.output &&
  values.compare &&
  resolve(values.output) === resolve(values.compare)
) {
  throw new Error('Choose a different output file to preserve the baseline');
}
const implementation = values.profile
  ? 'profile'
  : values.reference
    ? 'reference'
    : 'release';
const baseline = values.compare && (await readReport(values.compare));

async function measure(input, origin, report) {
  const browser = await engine.launch(
    engine === chromium
      ? {
          channel: channel === 'chromium' ? undefined : channel,
          args: ['--enable-precise-memory-info'],
        }
      : {}
  );
  let timer;
  try {
    const page = await browser.newPage();
    report.browser = browser.version();
    const errors = [];
    const kernels = [];
    if (values.simd) {
      page.on('console', (event) => {
        const match = /^PolySeg SIMD (active|disabled)$/.exec(event.text());
        if (match) kernels.push(match[1]);
      });
    }
    page.on('pageerror', (error) => errors.push(error.message));
    if (input.profile) {
      page.on('console', (event) => {
        if (event.text().startsWith('PolySeg profile '))
          console.error(event.text());
      });
    }
    await page.goto(origin);
    const evaluate = () =>
      page.evaluate((scenario) => window.measure(scenario), input);
    const result = await Promise.race([
      input.kind === 'memory' && engine === chromium
        ? sampleMemory(browser, page, evaluate)
        : evaluate(),
      new Promise((_, reject) => {
        page.once('crash', () =>
          reject(new Error('Renderer crashed on ' + input.path))
        );
        page.once('close', () =>
          reject(new Error('Page closed during ' + input.path))
        );
        browser.once('disconnected', () =>
          reject(new Error('Browser disconnected during ' + input.path))
        );
        timer = setTimeout(
          () => reject(new Error('Timed out after 15 minutes: ' + input.path)),
          900000
        );
      }),
    ]);
    if (values.simd) {
      result.kernels = kernels;
      if (
        result.tests.some((t) => t.name === 'convertLabelmapToSurface') &&
        !kernels.includes(values.simd === 'off' ? 'disabled' : 'active')
      ) {
        errors.push('Did not observe the requested smoothing kernel');
      }
    }
    result.issues = [...errors, ...issuesFor(result, implementation)];
    if (result.processMemory?.error)
      console.error('RSS sampling unavailable', result.processMemory.error);
    return { ...result, browser: report.browser, cpu: report.cpu };
  } finally {
    clearTimeout(timer);
    // Browser shutdown is outside all conversion timings. Bound it separately
    // so a lost process cannot leave a long batch waiting indefinitely.
    let shutdown;
    try {
      await Promise.race([
        browser.close(),
        new Promise((_, reject) => {
          shutdown = setTimeout(
            () =>
              reject(new Error('Browser shutdown stalled after ' + input.path)),
            30000
          );
        }),
      ]);
    } finally {
      clearTimeout(shutdown);
    }
  }
}

const directory = await mkdtemp(join(tmpdir(), 'polyseg-'));
let server;
try {
  const { routes, alias, wasm, launcher } = await prepare(
    directory,
    scenarios,
    implementation
  );
  const output = join(directory, 'bundle');
  await mkdir(output);
  await bundle(output, alias, values.simd);
  server = await serve(output, routes);
  const origin = 'http://127.0.0.1:' + server.address().port;
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: import.meta.dirname,
      encoding: 'utf8',
    }).trim();
  const report = {
    schema: 1,
    channel,
    simd: values.simd,
    implementation,
    wasm,
    launcher,
    reference: original.source,
    fixtures: original.inputs,
    revision: git('rev-parse', 'HEAD'),
    dirty: !!git('status', '--porcelain', '--', '..', '../../polyseg-wasm'),
    worker: sha(
      await readFile(
        join(import.meta.dirname, '../dist/esm/workers/polySegConverters.js')
      )
    ),
    started: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0].model,
    memoryBytes: totalmem(),
    node: process.version,
    scenarios,
    results: [],
  };
  const start = performance.now();
  for (const input of scenarios) {
    const before = performance.now();
    console.error(
      'Measuring',
      implementation,
      input.path,
      '(' + input.n + ' warm)'
    );
    const result = await measure(input, origin, report);
    result.wallSeconds = Number(
      ((performance.now() - before) / 1000).toFixed(2)
    );
    report.results.push(result);
    if (result.issues.length) {
      console.error(input.path, result.issues);
      process.exitCode = 1;
    }
    if (!values.json) {
      console.table(
        result.tests.map(({ name, first, median, mad, p95 }) => ({
          name,
          first,
          median,
          mad,
          p95,
        }))
      );
    }
    await saveReport(values.output, report);
  }
  report.seconds = Number(((performance.now() - start) / 1000).toFixed(2));
  if (baseline) {
    report.comparison = compareReports(baseline, report);
    if (report.comparison.rows.some((r) => !r.valid)) process.exitCode = 1;
    if (!values.json) console.table(report.comparison.rows);
    for (const warning of report.comparison.warnings) console.error(warning);
  }
  await saveReport(values.output, report);
  if (values.json) {
    // Preserve the original positional / --all fixture CLI.
    const legacy =
      !values.full &&
      !values.quick &&
      !values.profile &&
      !values.reference &&
      !values.compare &&
      scenarios.every((x) => !x.kind);
    console.log(JSON.stringify(legacy ? report.results : report, null, 2));
  } else {
    console.log(
      report.results.length,
      'scenarios in',
      report.seconds,
      'seconds'
    );
  }
} finally {
  server?.closeAllConnections();
  server?.close();
  await rm(directory, { recursive: true, force: true });
}
