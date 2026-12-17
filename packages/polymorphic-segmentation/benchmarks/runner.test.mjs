import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { Script } from 'node:vm';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cases, fixtures, selectCases } from './cases.mjs';
import {
  compareReports,
  original,
  issuesFor,
  prepare,
} from './compatibility.mjs';
import { summarize, createTimer } from './timing.mjs';
import { readReport, saveReport } from './reports.mjs';
import { readPortability } from './portability.mjs';

test('every quick and full workload has a frozen output for each operation', async () => {
  const generated = JSON.parse(
    await readFile(new URL('./reference/synthetic.json', import.meta.url))
  );
  const known = { ...original.outputs, ...generated };
  const full = selectCases({ full: true });
  assert.deepEqual(Object.keys(known).sort(), full.map((x) => x.path).sort());
  const count = (inputs) =>
    inputs.flatMap((x) => Object.keys(known[x.path])).length;
  assert.equal(count(full), 121);
  assert.equal(count(selectCases({ quick: true })), 39);
  for (const scenario of full.filter(
    (x) => x.kind === 'volume' || x.kind === 'labels'
  )) {
    const outputs = generated[scenario.path];
    assert.ok(outputs['worker.allLabels']);
    assert.equal(
      outputs['addon.computeSurfaceData'],
      outputs['worker.allLabels']
    );
  }
});

test('selecting cases does not mutate defaults or include worker-only profiling runs', () => {
  assert.equal(selectCases({ full: true }).length, cases.length);
  assert.equal(selectCases({ all: true }).length, 8);
  assert.equal(selectCases({})[0].path, 'Trans.dat');
  assert.equal(selectCases({ quick: true })[0].n, 3);
  assert.equal(selectCases({ full: true })[0].n, 9);
  assert.equal(selectCases({ case: ['edit'], samples: '10' })[0].n, 10);
  assert.throws(() => selectCases({ quick: true, full: true }), /Choose one/);
  assert.throws(() => selectCases({ profile: true, case: ['edit'] }), /direct/);
  assert.throws(() => selectCases({ case: ['missing'] }), /Unknown/);
  assert.throws(() => selectCases({ samples: '0' }), /positive integer/);
});

test('the frozen module and all eight inputs match their SHA-256 digests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'polyseg-test-'));
  try {
    const frozen = await prepare(directory, fixtures, 'reference');
    assert.equal(frozen.wasm, original.module['ICRPolySeg.wasm']);
    assert.equal(frozen.launcher, original.module['ICRPolySeg.js']);
    assert.equal(Object.keys(original.inputs).length, 8);
    assert.equal(
      Object.values(original.outputs).flatMap(Object.keys).length,
      58
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('frozen output validation catches omissions, data changes and grid changes', () => {
  const path = 'Trans.dat';
  const result = {
    path,
    tests: Object.entries(original.outputs[path]).map(([name, expected]) => ({
      name,
      expected: structuredClone(expected),
    })),
  };
  assert.deepEqual(issuesFor(result, 'release'), []);
  result.tests.pop();
  result.tests[0].expected.hashes[0] = 'bad';
  result.tests[1].expected.origin[0]++;
  assert.equal(issuesFor(result, 'release').length, 3);
});

test('median and MAD exclude the first call, and p95 needs 20 warm samples', async () => {
  const samples = [10, 1, 4, 2];
  const stats = summarize(samples);
  assert.equal(stats.median, 3);
  assert.equal(stats.mad, 1.5);
  assert.equal(stats.p95, undefined);
  assert.deepEqual(samples, [10, 1, 4, 2]);
  assert.equal(summarize(Array.from({ length: 20 }, (_, i) => i + 1)).p95, 19);
  assert.throws(() => summarize([NaN]), /finite/);
  const report = { n: 3, tests: [] };
  const time = createTimer(report, undefined, (x) => x);
  await time('deterministic', (i, stages) => {
    stages.step = i === 0 ? 100 : i;
    return 42;
  });
  const test = report.tests[0];
  assert.equal(test.stages.step.first, 100);
  assert.equal(test.stages.step.median, 2);
  assert.equal(test.samples.length, 3);
  await assert.rejects(
    time('inconsistent', (i) => (i === 3 ? 5 : 4)),
    /inconsistent/
  );
});

test('a failed correctness check never produces a speedup', () => {
  const previous = {
    schema: 1,
    implementation: 'reference',
    fixtures: {},
    scenarios: [{ path: 'a', n: 3, side: 64 }],
    results: [
      {
        path: 'a',
        issues: [],
        tests: [{ name: 'b', median: 10, expected: { hashes: ['x'] } }],
      },
    ],
  };
  const current = structuredClone(previous);
  current.implementation = 'release';
  const result = current.results[0];
  result.tests[0].median = 5;
  assert.equal(compareReports(previous, current).rows[0].speedup, 2);
  result.issues.push('failed');
  assert.equal(compareReports(previous, current).rows[0].speedup, null);
  result.issues = [];
  result.tests[0].expected.hashes[0] = 'y';
  assert.equal(compareReports(previous, current).rows[0].valid, false);
  current.scenarios[0].side = 128;
  assert.throws(() => compareReports(previous, current), /different inputs/);
  current.implementation = 'profile';
  assert.throws(() => compareReports(previous, current), /diagnostic/);
});

test('synthetic checks fail closed for unknown, omitted and duplicate operations', () => {
  const test = {
    name: 'convertContourRoiToSurface',
    expected: { hashes: ['bad'] },
  };
  const result = { path: 'points-1000', tests: [test, test] };
  const issues = issuesFor(result, 'release');
  assert.ok(issues.includes('Duplicate operation'));
  assert.ok(issues.includes('convertContourRoiToRibbon missing'));
  assert.ok(issues.includes('worker.convertContourToSurface missing'));
  assert.ok(issues.some((x) => x.includes('frozen synthetic output')));
  assert.equal(issuesFor({ path: 'unknown', tests: [] }, 'release').length, 1);
  assert.ok(
    issuesFor({ path: 'geometry', tests: [] }, 'release').some((x) =>
      x.includes('geometry checks missing')
    )
  );
});

test('plain and compressed baselines reject interrupted runs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'polyseg-reports-'));
  try {
    for (const name of ['run.json', 'run.json.gz']) {
      const file = join(directory, name);
      const run = { schema: 1, scenarios: [{ path: 'a' }], results: [] };
      await saveReport(file, run);
      await assert.rejects(readReport(file), /complete/);
      run.results.push({ path: 'a' });
      run.seconds = 1.5;
      await saveReport(file, run);
      assert.deepEqual(await readReport(file), run);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('the offline report embeds measurements as data and compiles without dependencies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'polyseg-html-'));
  try {
    const input = join(directory, 'test.json.gz');
    const output = join(directory, 'report.html');
    const run = {
      schema: 1,
      scenarios: [],
      results: [],
      seconds: 1,
      implementation: 'release',
      wasm: 'test',
      revision: 'a',
      started: '2026-12-14',
      cpu: '</script><script>invalid</script>',
    };
    await saveReport(input, run);
    execFileSync(process.execPath, [
      join(import.meta.dirname, 'report.mjs'),
      '--input',
      input,
      '--before',
      input,
      '--output',
      output,
    ]);
    const html = await readFile(output, 'utf8');
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 2);
    const payload = JSON.parse(scripts[0][1]);
    assert.deepEqual(payload.before, run);
    assert.deepEqual(payload.run, {
      ...run,
      comparison: compareReports(run, run),
    });
    assert.doesNotThrow(() => new Script(scripts[1][1]));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('archived baseline, reference and diagnostic samples match their output manifests', async () => {
  const read = (name) =>
    readReport(join(import.meta.dirname, 'baseline', name + '.json.gz'));
  const reference = await read('reference');
  const release = await read('release');
  const profile = await read('profile');
  const optimized = await read('optimized');
  const repeat = await read('optimized-repeat');
  const stages = await read('optimized-profile');
  assert.notEqual(optimized.wasm, release.wasm);
  assert.equal(optimized.wasm, repeat.wasm);
  assert.notEqual(stages.wasm, optimized.wasm);
  for (const [previous, current] of [
    [release, optimized],
    [release, repeat],
    [profile, stages],
  ]) {
    assert.deepEqual(current.scenarios, previous.scenarios);
    assert.deepEqual(current.comparison, compareReports(previous, current));
    assert.ok(current.comparison.rows.every((row) => row.valid));
  }
  assert.equal(reference.wasm, original.module['ICRPolySeg.wasm']);
  assert.equal(release.wasm, reference.wasm);
  assert.notEqual(profile.wasm, release.wasm);
  assert.deepEqual(compareReports(reference, release), release.comparison);
  assert.ok(release.comparison.rows.every((row) => row.valid));
  for (const run of [
    reference,
    release,
    profile,
    optimized,
    repeat,
    stages,
    await read('quick'),
    await read('repeat-release'),
    await read('repeat-reference'),
  ]) {
    for (const result of run.results) {
      assert.deepEqual(result.issues, []);
      assert.deepEqual(issuesFor(result, run.implementation), []);
      for (const operation of result.tests) {
        assert.equal(operation.samples.length, result.n);
        assert.equal(summarize(operation.samples).median, operation.median);
        if (run.implementation === 'profile') {
          assert.ok(operation.stages['JS to WASM']);
          assert.ok(operation.memory.after.every((x) => x.nativeBytes > 0));
        }
      }
    }
  }
});

test('each archived browser runs the same release with SIMD and with the scalar fallback', async () => {
  const dir = join(import.meta.dirname, 'baseline');
  const optimized = await readReport(join(dir, 'optimized.json.gz'));
  const pairs = await readPortability(join(dir, 'portability'), optimized);
  assert.deepEqual(pairs.map((p) => p.channel).sort(), [
    'chrome',
    'firefox',
    'msedge',
    'webkit',
  ]);
  for (const p of pairs) {
    assert.equal(p.check.matches, 121);
    assert.equal(p.off.matches, 121);
    assert.equal(p.check.calls, 998);
    assert.equal(p.off.calls, 998);
    assert.equal(p.off.kernels, p.check.kernels);
    assert.ok(p.check.kernels > 0);
  }
});

test('the portability report rejects missing pairs, different binaries and mislabeled kernels', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'polyseg-matrix-'));
  try {
    const source = join(import.meta.dirname, 'baseline');
    const run = await readReport(join(source, 'optimized.json.gz'));
    const check = await readReport(
      join(source, 'portability/chrome-check.json.gz')
    );
    const file = join(dir, 'current.json');
    const pair = () => readPortability(dir, run);
    await saveReport(file, check);
    await assert.rejects(pair, /Supply paired/);
    await saveReport(file, { ...check, wasm: 'other' });
    await assert.rejects(pair, /same release/);
    await saveReport(file, { ...check, simd: 'off' });
    await assert.rejects(pair, /Unverified SIMD/);
    check.results[0].tests[0].samples.pop();
    await saveReport(file, check);
    await assert.rejects(pair, /timings/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
