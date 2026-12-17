import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readReport } from './reports.mjs';
import { compareReports } from './compatibility.mjs';
import { readPortability } from './portability.mjs';

const { values } = parseArgs({
  options: {
    input: { type: 'string' },
    before: { type: 'string' },
    portability: { type: 'string' },
    profile: { type: 'string' },
    output: { type: 'string' },
  },
});
if (
  !values.input ||
  !values.output?.endsWith('.html') ||
  [values.input, values.before, values.profile].some(
    (f) => f && resolve(f) === resolve(values.output)
  )
) {
  throw new Error(
    'Use --input run.json [--before baseline.json] [--profile stages.json] [--portability directory] --output report.html'
  );
}
const run = await readReport(values.input);
const portability =
  values.portability && (await readPortability(values.portability, run));
const before = values.before && (await readReport(values.before));
if (before) {
  // Recompute from the two complete reports. Never pair a speedup recorded
  // against some other baseline with the raw samples shown in this report.
  run.comparison = compareReports(before, run);
}
const profile = values.profile && (await readReport(values.profile));
if (
  profile &&
  (profile.implementation !== 'profile' || run.implementation === 'profile')
) {
  throw new Error('Supply a separate native stage report with --profile');
}
const template = await readFile(
  join(import.meta.dirname, 'report.html'),
  'utf8'
);
const payload = JSON.stringify({
  run,
  profile,
  before,
  portability,
}).replaceAll('<', '\\u003c');
await writeFile(
  values.output,
  template.replace('<!-- POLYSEG_DATA -->', () => payload)
);
