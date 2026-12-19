import assert from 'node:assert/strict';
import test from 'node:test';
import { releasePlan } from './release-mode.mjs';
import { isEntryPoint, publicationPlan } from './workspace-packages.mjs';

test('runs a release script only as the entry point, including on early Node 24', () => {
  const filename = process.argv[1];
  assert.equal(isEntryPoint({ filename }), true);
  assert.equal(isEntryPoint({ filename: 'another-script.mjs' }), false);
  assert.equal(isEntryPoint({ main: false, filename }), false);
  assert.equal(isEntryPoint({ main: true }), true);
});

const version = '6.0.0-beta.2';
const core = '@cornerstonejs/core';
const wasm = '@cornerstonejs/polyseg-wasm';

function taggedTree({
  head = 'tip',
  includeWasm = false,
  coreVersion = version,
} = {}) {
  const files = {
    'packages/core/package.json': { name: core, version: coreVersion },
    'packages/tools/package.json': { name: '@cornerstonejs/tools', version },
    'packages/docs/package.json': { name: 'docs', private: true },
    'packages/tools/test/package.json': { name: 'fixture' },
  };
  if (includeWasm)
    files['packages/polyseg-wasm/package.json'] = { name: wasm, version };
  return async (command, ...args) => {
    switch (command) {
      case 'rev-parse':
        if (args[0] === 'HEAD') return head;
        assert.deepEqual(args, ['--verify', `refs/tags/v${version}^{commit}`]);
        return 'tagged';
      case 'merge-base':
        assert.deepEqual(args, ['--is-ancestor', 'tagged', 'HEAD']);
        return '';
      case 'ls-tree':
        assert.ok(args.includes('tagged'));
        return Object.keys(files).join('\0');
      case 'show':
        assert.ok(args[0].startsWith('tagged:'));
        return JSON.stringify(files[args[0].slice('tagged:'.length)]);
      default:
        assert.fail(`Unexpected git command ${command}`);
    }
  };
}

test('a package introduced after the tag does not trigger recovery', async () => {
  const result = await releasePlan(version, taggedTree(), async (packages) => {
    assert.deepEqual(
      packages.map((p) => p.name),
      [core, '@cornerstonejs/tools']
    );
    return packages.filter((p) => p.name === wasm);
  });
  assert.deepEqual(result, {
    mode: 'release',
    commit: 'tagged',
    directory: '.',
  });
});

test('a partial release rebuilds the original tree, excluding later additions', async () => {
  const result = await releasePlan(version, taggedTree(), async () => [
    `${core}@${version}`,
  ]);
  assert.deepEqual(result, {
    mode: 'recover',
    commit: 'tagged',
    directory: 'recovery',
    absent: [`${core}@${version}`],
  });
});

test('an ordinary release checks WASM once a tag has included it', async () => {
  const result = await releasePlan(
    version,
    taggedTree({ includeWasm: true }),
    async (packages) => {
      assert.ok(
        packages.some((p) => p.name === wasm && p.manifest.version === version)
      );
      return [];
    }
  );
  assert.equal(result.mode, 'release');
});

test('a rerun of the version commit never increments the version', async () => {
  const result = await releasePlan(
    version,
    taggedTree({ head: 'tagged' }),
    assert.fail
  );
  assert.deepEqual(result, {
    mode: 'recover',
    commit: 'tagged',
    directory: '.',
  });
});

test('missing tags, inconsistent manifests and registry errors stop the release', async () => {
  await assert.rejects(
    releasePlan(
      version,
      async () => {
        throw new Error('unknown tag');
      },
      assert.fail
    ),
    /unknown tag/
  );
  await assert.rejects(
    releasePlan(version, taggedTree({ coreVersion: '5.19.4' }), assert.fail),
    /Invalid release manifest/
  );
  await assert.rejects(
    releasePlan(version, taggedTree(), async () => {
      throw new Error('registry unavailable');
    }),
    /registry unavailable/
  );
});

test('publish a new runtime dependency before its consumer and required peers first', () => {
  const addon = '@cornerstonejs/polymorphic-segmentation';
  const plan = publicationPlan([
    {
      name: addon,
      manifest: {
        dependencies: { [wasm]: version, comlink: '4.4.2' },
        peerDependencies: { [core]: version },
      },
    },
    { name: core, manifest: { devDependencies: { [addon]: version } } },
    {
      name: wasm,
      manifest: {
        peerDependencies: { [addon]: version },
        peerDependenciesMeta: { [addon]: { optional: true } },
      },
    },
  ]);
  assert.deepEqual(
    plan.map(({ entry }) => entry.name),
    [core, wasm, addon]
  );
  assert.deepEqual(plan[2].requires, [wasm, core]);
});

test('detect a release cycle before publishing any package', () => {
  assert.throws(
    () =>
      publicationPlan([
        { name: 'standalone', manifest: {} },
        { name: core, manifest: { dependencies: { [wasm]: version } } },
        { name: wasm, manifest: { dependencies: { [core]: version } } },
      ]),
    /Cyclic release dependencies/
  );
});
