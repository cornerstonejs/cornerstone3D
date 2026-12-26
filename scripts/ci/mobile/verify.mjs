import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PNG } from 'pngjs';
import { syntheticCheckCount } from './checks.mjs';
import { advisoryCases } from './devicePlan.mjs';
import { score } from './ct/score.mjs';
import { probeVerdict } from './probe/verdict.mjs';
const [root, ...dirs] = process.argv.slice(2);
if (!dirs.length)
  throw Error('Pass the fixture directory and at least one capture directory');
function fixture(file, sha, View) {
  const data = readFileSync(join(root, file));
  if (createHash('sha256').update(data).digest('hex') !== sha)
    throw Error('Invalid ' + file);
  return new View(
    data.buffer,
    data.byteOffset,
    data.length / View.BYTES_PER_ELEMENT
  );
}
// The reference study, read for the first CT capture that is scored: a run
// whose pages failed to start has no picture to compare with it.
let study;
function referenceStudy() {
  study ??= {
    ct: fixture(
      'ct.bin',
      '8d6d542a8a8485ed1705bd0691a518904f96f53c8c1b0cb175d7b1f0a364301f',
      Int16Array
    ),
    mask: fixture(
      'mask.bin',
      '3cc663ba86e51562fc4a762347aa8ffcbdb80a71732c921dc4c7d9fe7beb1a00',
      Uint8Array
    ),
  };
  return study;
}
// One row per capture for the job summary.
const rows = [];
function row(dir, result, notes, report) {
  const cells = [dir, report.gpu ?? '', result, notes];
  rows.push(
    '| ' + cells.map((c) => String(c).replace(/[|\n]/g, ' ')).join(' | ') + ' |'
  );
}
for (const dir of dirs) {
  // The probe and the 5.29.5 baseline are reported but never fail the run.
  const advisory = advisoryCases.has(basename(dir));
  let report = {};
  function failed(why) {
    console.error(dir, why);
    row(dir, advisory ? 'fails (advisory)' : 'FAIL', why, report);
    if (!advisory) process.exitCode = 1;
  }
  try {
    report = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));
    if (report.status && report.status !== 'completed')
      throw Error(
        report.status +
          (report.refused
            ? '; not in the build: ' + report.refused.join(', ')
            : '')
      );
    // A page that failed while it loaded sent its error alone (startup.js).
    if (report.stage === 'load') {
      failed('did not start: ' + report.errors.join('; '));
      continue;
    }
    const frame = (key) => {
      const png = PNG.sync.read(readFileSync(join(dir, key + '.png')));
      if (
        png.width !== png.height ||
        png.width !== report.shots[key].w ||
        png.height !== report.shots[key].h
      )
        throw Error('Invalid dimensions ' + key);
      return png;
    };
    if (report.version === 'probe') {
      const verdict = probeVerdict(report);
      console.log(dir, 'vertex probe:', verdict);
      row(dir, 'probe (advisory)', verdict, report);
      continue;
    }
    if (report.version === 'synthetic') {
      if (
        !report.done ||
        report.errors.length ||
        report.results.length !== syntheticCheckCount ||
        report.results.some((t) => t.error)
      )
        throw Error('Synthetic checks failed');
      console.log(dir, syntheticCheckCount, 'synthetic checks passed');
      row(dir, 'pass', syntheticCheckCount + ' checks', report);
      continue;
    }
    const pilot = process.env.REPLAY_PILOT === '1';
    const { ct, mask } = referenceStudy();
    const { metrics, errors } = score(frame, ct, mask, report, { pilot });
    if (!pilot)
      writeFileSync(
        join(dir, 'metrics.json'),
        JSON.stringify({ metrics, errors }, null, 2)
      );
    console.log(
      dir,
      metrics.ct,
      metrics.sagittalCT,
      metrics.fill.dice,
      metrics.sagittal.dice,
      metrics.accepted,
      errors
    );
    if (errors.length) failed(errors.join('; '));
    else row(dir, advisory ? 'passes (advisory)' : 'pass', '', report);
  } catch (e) {
    failed(e.message);
  }
}
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      `### ${process.env.SUMMARY_TITLE || 'Mobile pictures'}`,
      '',
      '| Capture | GPU | Result | Notes |',
      '| --- | --- | --- | --- |',
      ...rows,
      '',
      '',
    ].join('\n')
  );
