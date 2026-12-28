import { appendFile, readFile } from 'node:fs/promises';
import { execa } from 'execa';
import semver from 'semver';
import {
  findUnpublished,
  isEntryPoint,
  isPublishable,
} from './workspace-packages.mjs';

async function git(...args) {
  const { stdout } = await execa('git', args);
  return stdout;
}

// git exits with 1 when the commit is no ancestor. Any other code is a fault,
// such as a missing commit, and says nothing about the history.
async function isInHistory(commit, readGit) {
  try {
    await readGit('merge-base', '--is-ancestor', commit, 'HEAD');
    return true;
  } catch (error) {
    if (error.exitCode === 1) return false;
    throw error;
  }
}

// The tag was pushed atomically with its version commit before npm was
// contacted. Only that tree tells us which packages npm should already hold.
// A package can have been added, renamed or removed since the release.
//
// A squash merge of beta brings the version to main without its tagged commit.
// The next release can follow when npm holds every package of that version. It
// cannot complete the version from here, because nothing shows that the tagged
// tree is the code of this branch.
export async function releasePlan(
  version,
  readGit = git,
  missing = findUnpublished
) {
  if (!version || semver.valid(version) !== version) {
    throw new Error('Invalid core release version');
  }
  const tag = `refs/tags/v${version}`;
  const commit = await readGit('rev-parse', '--verify', `${tag}^{commit}`);
  const inHistory = await isInHistory(commit, readGit);
  const tree = await readGit(
    'ls-tree',
    '-rz',
    '--name-only',
    commit,
    '--',
    'packages'
  );
  const packages = [];
  for (const path of tree.split('\0')) {
    if (!/^packages\/[^/]+\/package\.json$/.test(path)) continue;
    const manifest = JSON.parse(await readGit('show', `${commit}:${path}`));
    const entry = { name: manifest.name, manifest };
    if (!isPublishable(entry)) continue;
    if (!entry.name || manifest.version !== version) {
      throw new Error(`Invalid release manifest at ${tag}:${path}`);
    }
    packages.push(entry);
  }
  if (!packages.some((pkg) => pkg.name === '@cornerstonejs/core')) {
    throw new Error(`Missing published core manifest at ${tag}`);
  }

  // Re-running the tagged commit should retry the publish and GitHub
  // release, even if npm has already accepted every package.
  if ((await readGit('rev-parse', 'HEAD')) === commit) {
    return { mode: 'recover', commit, directory: '.' };
  }
  const absent = await missing(packages);
  if (absent.length && !inHistory) {
    throw new Error(
      `v${version} is not in the history of this branch, and npm does not ` +
        `hold ${absent.join(', ')}. Start a manual run on the branch that ` +
        `holds ${tag} to publish them, then run this branch again.`
    );
  }
  if (absent.length) {
    return { mode: 'recover', commit, directory: 'recovery', absent };
  }
  return { mode: 'release', commit, directory: '.' };
}

async function run() {
  const { version } = JSON.parse(
    await readFile('packages/core/package.json', 'utf8')
  );
  const { mode, commit, directory, absent } = await releasePlan(version);
  if (absent) {
    console.error(`Incomplete v${version} on npm: ${absent.join(', ')}`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(
      process.env.GITHUB_OUTPUT,
      `mode=${mode}\ncommit=${commit}\ndirectory=${directory}\n`
    );
  }
  console.log(mode);
}

if (isEntryPoint(import.meta)) {
  run().catch((err) => {
    console.error('Error encountered while choosing the release mode:', err);
    process.exitCode = 1;
  });
}
