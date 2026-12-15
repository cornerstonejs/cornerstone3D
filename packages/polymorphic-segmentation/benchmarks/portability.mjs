import { isDeepStrictEqual } from 'node:util';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { summarize } from './timing.mjs';
import { readReport } from './reports.mjs';
import { compareReports, issuesFor } from './compatibility.mjs';

// Only pair the same machine, builds and inputs. Cross-browser comparisons
// here are output comparisons. Timings are paired within one browser.
export async function readPortability(directory, release) {
  const groups = new Map();
  for (const file of (await readdir(directory)).sort()) {
    if (!/\.json(\.gz)?$/.test(file)) continue;
    const run = await readReport(join(directory, file));
    const { channel, browser, simd } = run;
    if (
      !channel ||
      !browser ||
      !['check', 'off'].includes(simd) ||
      run.implementation !== 'release' ||
      ['wasm', 'launcher', 'worker', 'cpu', 'arch', 'platform'].some(
        (k) => run[k] !== release[k]
      ) ||
      !isDeepStrictEqual(run.scenarios, release.scenarios)
    ) {
      throw new Error(
        'Expected the same release, machine and suite in ' + file
      );
    }
    const group = groups.get(channel) ?? { channel, browser };
    if (group.browser !== browser || group[simd])
      throw new Error('Duplicate or mixed browser versions for ' + channel);
    const { rows } = compareReports(release, run);
    for (const [i, result] of run.results.entries()) {
      const { path, n } = run.scenarios[i];
      if (
        result.path !== path ||
        result.n !== n ||
        result.browser !== browser ||
        result.tests.some(
          (t) =>
            t.samples.length !== n || summarize(t.samples).median !== t.median
        )
      ) {
        throw new Error('Inconsistent paths, browser or timings in ' + file);
      }
    }
    const kernels = run.results.flatMap((r) => r.kernels ?? []);
    const expected = simd === 'off' ? 'disabled' : 'active';
    if (
      !kernels.length ||
      kernels.some((k) => k !== expected) ||
      run.results.some((r) => issuesFor(r, 'release').length) ||
      rows.some((r) => !r.valid) ||
      rows.length !== release.results.flatMap((r) => r.tests).length
    ) {
      throw new Error('Unverified SIMD path or mismatched output in ' + file);
    }
    group[simd] = {
      matches: rows.length,
      kernels: kernels.length,
      calls: run.results
        .flatMap((r) => r.tests)
        .reduce((n, t) => n + t.samples.length + 1, 0),
      labels: rows
        .filter((r) => r.name.startsWith('convertLabelmapToSurface'))
        .map(({ name, path, after }) => ({ name, path, median: after })),
    };
    groups.set(channel, group);
  }
  const paired = [...groups.values()];
  if (!paired.length || paired.some((p) => !p.check || !p.off)) {
    throw new Error(
      'Supply paired --simd check and --simd off runs for each browser'
    );
  }
  for (const { channel, check, off } of paired) {
    if (check.kernels !== off.kernels || check.calls !== off.calls) {
      throw new Error('Unequal kernel or call counts for ' + channel);
    }
  }
  return paired;
}
