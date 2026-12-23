import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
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
  ancestry = async () => '',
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
        return ancestry();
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

function failsWith(exitCode) {
  return async () => {
    throw Object.assign(new Error(`git exited with ${exitCode}`), { exitCode });
  };
}

test('only the answer "no ancestor" lets a published version pass', async () => {
  const published = async () => [];
  const squashed = taggedTree({ ancestry: failsWith(1) });
  assert.equal(
    (await releasePlan(version, squashed, published)).mode,
    'release'
  );
  for (const exitCode of [128, undefined]) {
    await assert.rejects(
      releasePlan(
        version,
        taggedTree({ ancestry: failsWith(exitCode) }),
        published
      ),
      /git exited with/
    );
  }
  await assert.rejects(
    releasePlan(version, squashed, async () => {
      throw new Error('registry unavailable');
    }),
    /registry unavailable/
  );
  await assert.rejects(
    releasePlan(
      version,
      taggedTree({ ancestry: failsWith(1), coreVersion: '5.19.4' }),
      published
    ),
    /Invalid release manifest/
  );
});

/**
 * A repository with a release of `version` on beta, and an `npm` command that
 * answers from a file. The script runs in it as the workflow runs it. Neither
 * the real registry nor a remote is involved.
 */
async function releaseFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'release-mode-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, 'repository');
  const bin = join(directory, 'bin');
  const registry = join(directory, 'registry');
  const output = join(directory, 'output');
  await mkdir(cwd);
  await mkdir(bin);
  await writeFile(
    join(bin, 'npm'),
    `#!/bin/sh
[ "$1 $3" = "view version" ] || { echo "unexpected npm $*" >&2; exit 2; }
[ -f '${registry}' ] || { echo 'npm error network timeout' >&2; exit 1; }
grep -qxF "$2" '${registry}' && exit 0
echo 'npm error code E404' >&2
exit 1
`
  );
  await chmod(join(bin, 'npm'), 0o755);
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    // No signing, hooks or default branch of the machine.
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.test',
    GITHUB_OUTPUT: output,
  };
  const git = async (...args) =>
    (await execa('git', args, { cwd, env })).stdout;
  const commit = async (message, packageVersion) => {
    for (const name of ['core', 'tools']) {
      await mkdir(join(cwd, 'packages', name), { recursive: true });
      await writeFile(
        join(cwd, 'packages', name, 'package.json'),
        JSON.stringify({
          name: `@cornerstonejs/${name}`,
          version: packageVersion,
        })
      );
    }
    await git('add', '-A');
    await git('commit', '--allow-empty', '-m', message);
  };
  await git('init', '--initial-branch', 'main');
  await commit('chore(version): 5.29.8', '5.29.8');
  await git('tag', 'v5.29.8');
  await git('checkout', '-b', 'beta');
  await commit('chore(version): beta', version);
  await git('tag', `v${version}`);
  await git('checkout', 'main');

  return {
    git,
    commit,
    tagged: await git('rev-parse', `v${version}`),
    /** What npm holds. Without a call, the registry does not answer. */
    publish: (...names) =>
      writeFile(
        registry,
        names.map((name) => `@cornerstonejs/${name}@${version}\n`).join('')
      ),
    async run() {
      await rm(output, { force: true });
      const script = fileURLToPath(
        new URL('release-mode.mjs', import.meta.url)
      );
      const { exitCode, stdout, stderr } = await execa(
        process.execPath,
        [script],
        { cwd, env, reject: false }
      );
      const written = await readFile(output, 'utf8').catch(() => '');
      return { exitCode, stdout, stderr, output: written };
    },
  };
}

const released = (commit) => `mode=release\ncommit=${commit}\ndirectory=.\n`;

test('releases after a squash merge of beta, and after the next change on main', async (t) => {
  const { git, commit, publish, run, tagged } = await releaseFixture(t);
  await publish('core', 'tools');
  await git('merge', '--squash', 'beta');
  await git('commit', '-m', 'feat!: 6.0 (#1)');
  await assert.rejects(git('merge-base', '--is-ancestor', tagged, 'HEAD'));

  for (const change of [undefined, 'fix(core): a later change (#2)']) {
    if (change) await commit(change, version);
    const result = await run();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'release');
    assert.equal(result.output, released(tagged));
  }
});

test('refuses a squash merge of a version that npm holds in part or cannot confirm', async (t) => {
  const { git, publish, run } = await releaseFixture(t);
  await git('merge', '--squash', 'beta');
  await git('commit', '-m', 'feat!: 6.0 (#1)');

  const unanswered = await run();
  assert.equal(unanswered.exitCode, 1);
  assert.match(unanswered.stderr, /Cannot read the registry/);
  assert.equal(unanswered.output, '');

  await publish('core');
  const partial = await run();
  assert.equal(partial.exitCode, 1);
  assert.match(partial.stderr, /not in the history of this branch/);
  assert.match(partial.stderr, /@cornerstonejs\/tools@6\.0\.0-beta\.2/);
  assert.doesNotMatch(partial.stderr, /@cornerstonejs\/core@/);
  assert.equal(partial.output, '');

  await publish('core', 'tools');
  await git('tag', '-d', `v${version}`);
  const untagged = await run();
  assert.equal(untagged.exitCode, 1);
  assert.equal(untagged.output, '');
});

test('a merge commit of beta releases, or completes a partial release', async (t) => {
  const { git, publish, run, tagged } = await releaseFixture(t);
  await git('merge', '--no-ff', '-m', 'Merge beta', 'beta');

  await publish('core', 'tools');
  assert.equal((await run()).output, released(tagged));

  await publish('tools');
  const partial = await run();
  assert.equal(partial.exitCode, 0, partial.stderr);
  assert.equal(
    partial.output,
    `mode=recover\ncommit=${tagged}\ndirectory=recovery\n`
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
