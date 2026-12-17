import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';

export async function readReport(file) {
  const bytes = await readFile(file);
  const report = JSON.parse(
    (file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString()
  );
  if (
    report.schema !== 1 ||
    !Array.isArray(report.results) ||
    !Array.isArray(report.scenarios) ||
    report.results.length !== report.scenarios.length ||
    !Number.isFinite(report.seconds)
  ) {
    throw new Error('Expected a complete PolySeg --output report in ' + file);
  }
  return report;
}

export async function saveReport(file, report) {
  if (!file) return;
  const json = JSON.stringify(report, null, 2) + '\n';
  await writeFile(
    file,
    file.endsWith('.gz') ? gzipSync(json, { level: 9 }) : json
  );
}
