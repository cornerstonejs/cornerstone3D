import { execa } from 'execa';
import fs from 'fs/promises';
import {
  getAllPackages,
  isEntryPoint,
  isPublishable,
} from './scripts/workspace-packages.mjs';

// Sets every package to the version that version.mjs computed, then commits and
// tags that change locally.
//
// The workflow pushes the version commit and tag together before publication.
// Recovery can then rebuild the exact release even after the branch advances.

// No command below asks a question. execa connects stdin to a pipe and never
// closes that pipe, so a child that reads stdin waits for an answer that never
// arrives. Such a child holds the release for as long as the workflow allows.
// `ignore` gives the child an end of file at once: the command fails, the
// release stops, and the log names the command that failed.
function runCommand(file, args, options) {
  return execa(file, args, { ...options, stdin: 'ignore' });
}

// Release checks can prepare an isolated copy without creating a commit or tag.
export async function prepareVersion() {
  const nextVersion = (await fs.readFile('./version.txt', 'utf-8')).trim();

  if (!nextVersion) {
    throw new Error('version.txt is empty. Run version.mjs first.');
  }

  console.log('Next version:', nextVersion);

  // One read, then one filter. Two reads would answer two sets of objects, and
  // the version written below would not reach the manifests written later.
  const allPackages = await getAllPackages();
  const publishable = allPackages.filter(isPublishable);
  const publishableNames = new Set(publishable.map((entry) => entry.name));

  for (const entry of publishable) {
    entry.manifest.version = nextVersion;
  }

  // Each manifest pins its `@cornerstonejs` dependencies to an exact version, so
  // every range that names a package of this release moves with the release.
  for (const entry of allPackages) {
    for (const dependencyType of [
      'peerDependencies',
      'dependencies',
      'devDependencies',
    ]) {
      const dependencies = entry.manifest[dependencyType];

      if (!dependencies) {
        continue;
      }

      for (const dependency of Object.keys(dependencies)) {
        if (publishableNames.has(dependency)) {
          dependencies[dependency] = nextVersion;
          console.log(
            `${entry.name}: ${dependencyType} ${dependency} -> ${nextVersion}`
          );
        }
      }
    }
  }

  for (const entry of allPackages) {
    await fs.writeFile(
      entry.manifestPath,
      JSON.stringify(entry.manifest, null, 2) + '\n'
    );
    await runCommand('npx', ['prettier', '--write', entry.manifestPath]);
  }

  // The lockfile records the version of every workspace package, and the repo
  // installs with a frozen lockfile, so the lockfile moves with the versions.
  console.log('Updating the lockfile...');
  await runCommand('pnpm', [
    'install',
    '--lockfile-only',
    '--no-frozen-lockfile',
  ]);
  await runCommand('npx', ['prettier', '--write', 'pnpm-lock.yaml']);

  for (const entry of allPackages) {
    await runCommand('node', ['./scripts/generate-version.js', entry.dir]);
  }
  return nextVersion;
}

async function run() {
  const nextVersion = await prepareVersion();
  await runCommand('git', ['add', '-A']);
  // The workflow sets HUSKY=0, so the pre-commit hook does not run here. That
  // hook runs `pnpm run lint-staged`, and pnpm verifies the dependencies of the
  // workspace before it runs a script. The new pnpm-lock.yaml above does not
  // match node_modules, so the check would stop the commit.
  await runCommand('git', [
    'commit',
    '-m',
    `chore(version): Update package versions to ${nextVersion}`,
  ]);
  // A lightweight tag, as every release tag of this repository is. `-c` keeps a
  // machine that signs its tags by default from asking for a tag message.
  await runCommand('git', [
    '-c',
    'tag.gpgsign=false',
    'tag',
    `v${nextVersion}`,
  ]);

  console.log(`Committed and tagged v${nextVersion}`);
}

if (isEntryPoint(import.meta)) {
  run().catch((err) => {
    console.error('Error encountered during version bump:', err);
    process.exit(1);
  });
}
