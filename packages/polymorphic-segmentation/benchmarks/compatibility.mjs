import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const root = join(import.meta.dirname, '../../polyseg-wasm');
const dir = join(import.meta.dirname, 'reference');
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = async (name) =>
  JSON.parse(await readFile(join(dir, name), 'utf8'));
export const original = await readJson('fixtures.json');
const synthetic = await readJson('synthetic.json');

export async function prepare(directory, inputs, implementation) {
  const reference = join(directory, 'reference');
  await mkdir(reference);
  for (const [name, digest] of Object.entries(original.module)) {
    const bytes = gunzipSync(await readFile(join(dir, name + '.gz')));
    if (sha(bytes) !== digest)
      throw new Error('Corrupt frozen reference ' + name);
    await writeFile(join(reference, name), bytes);
  }
  const routes = new Map();
  for (const name of ['ICRPolySeg.js', 'ICRPolySeg.wasm']) {
    routes.set('/reference/' + name, join(reference, name));
  }
  for (const { path, iso, kind } of inputs) {
    if (kind) continue;
    const file = join(
      root,
      'test/fixtures',
      iso ? 'niftis' : 'contour_rois',
      path
    );
    if (sha(await readFile(file)) !== original.inputs[path])
      throw new Error('Fixture changed: ' + path);
    routes.set('/' + path, file);
  }
  // Use the original wrapper for the isolated diagnostic binary. Release
  // benchmarks always go through the installed Cornerstone package.
  let alias = {};
  let binary = join(root, 'dist/esm/generated');
  if (implementation === 'reference') binary = reference;
  if (implementation === 'profile') {
    binary = join(directory, 'profile');
    await mkdir(binary);
    await writeFile(
      join(binary, 'index.js'),
      await readFile(join(reference, 'index.js'))
    );
    for (const name of ['ICRPolySeg.js', 'ICRPolySeg.wasm']) {
      const raw = await readFile(join(root, 'build/profile', name)).catch(
        () => {
          throw new Error(
            'Run pnpm --filter @cornerstonejs/polyseg-wasm build:profile first'
          );
        }
      );
      await writeFile(join(binary, name), raw);
    }
  }
  if (implementation !== 'release')
    alias = { '@cornerstonejs/polyseg-wasm$': join(binary, 'index.js') };
  const wasm = sha(await readFile(join(binary, 'ICRPolySeg.wasm')));
  const launcher = sha(await readFile(join(binary, 'ICRPolySeg.js')));
  if (
    implementation === 'release' &&
    (sha(await readFile(join(root, 'src/generated/ICRPolySeg.wasm'))) !==
      wasm ||
      sha(await readFile(join(root, 'src/generated/ICRPolySeg.js'))) !==
        launcher)
  ) {
    throw new Error(
      'Stale WASM build. Run pnpm --filter @cornerstonejs/polyseg-wasm build'
    );
  }
  return { routes, alias, wasm, launcher };
}

export function issuesFor(result, implementation) {
  const failures = [];
  const expected = original.outputs[result.path];
  const target = synthetic[result.path];
  if (!expected && !target) return ['No frozen outputs for ' + result.path];
  const names = new Set(result.tests.map((t) => t.name));
  if (names.size !== result.tests.length) failures.push('Duplicate operation');
  for (const name of Object.keys(expected ?? target)) {
    if (implementation === 'profile' && /^(worker|addon)\./.test(name))
      continue;
    if (!names.has(name)) failures.push(name + ' missing');
    if (result.path === 'geometry' && !result.geometry?.[name]) {
      failures.push(name + ' geometry checks missing');
    }
  }
  for (const test of result.tests) {
    const { name } = test;
    if (expected && !isDeepStrictEqual(test.expected, expected[name]))
      failures.push(name + ' differs from the original fixture output');
    if (!expected && sha(JSON.stringify(test.expected)) !== target?.[name])
      failures.push(name + ' differs from the frozen synthetic output');
  }
  for (const [name, check] of Object.entries(result.geometry ?? {})) {
    if (
      'dice' in check
        ? check.dice !== 1 || check.different !== 0
        : !check.topologyMatches ||
          check.vertexHausdorff !== 0 ||
          check.areaDelta !== 0 ||
          (check.volumeDelta ?? 0) !== 0
    ) {
      failures.push(name + ' geometry mismatch');
    }
  }
  return failures;
}

export function compareReports(previous, current) {
  if (
    previous.schema !== current.schema ||
    (previous.implementation === 'profile') !==
      (current.implementation === 'profile')
  ) {
    throw new Error(
      'Cannot compare different report formats or mix diagnostic and release timings'
    );
  }
  const warnings = ['browser', 'cpu', 'arch', 'platform']
    .filter((key) => previous[key] !== current[key])
    .map((key) => key + ' differs');
  const rows = [];
  for (const result of current.results) {
    const baseline = previous.results.find((r) => r.path === result.path);
    if (baseline && baseline.n !== result.n)
      warnings.push(result.path + ' warm sample counts differ');
    const config = (report) => {
      const scenario = report.scenarios.find((s) => s.path === result.path);
      if (!scenario) return undefined;
      const { n: _n, ...input } = scenario;
      return input;
    };
    if (
      !isDeepStrictEqual(config(previous), config(current)) ||
      previous.fixtures[result.path] !== current.fixtures[result.path]
    ) {
      throw new Error('Cannot compare different inputs for ' + result.path);
    }
    for (const test of result.tests) {
      const before = baseline?.tests.find((t) => t.name === test.name);
      if (!before)
        throw new Error(
          'Missing baseline for ' + result.path + ' ' + test.name
        );
      const valid =
        isDeepStrictEqual(before.expected, test.expected) &&
        !result.issues.length &&
        !baseline.issues.length;
      rows.push({
        path: result.path,
        name: test.name,
        valid,
        before: before.median,
        after: test.median,
        speedup:
          valid && test.median > 0
            ? Number((before.median / test.median).toFixed(3))
            : null,
      });
    }
  }
  return {
    implementation: previous.implementation,
    wasm: previous.wasm,
    revision: previous.revision,
    started: previous.started,
    warnings,
    rows,
  };
}
