import { execa } from 'execa';
import {
  getPublishablePackages,
  isPublished,
  publicationPlan,
} from './scripts/workspace-packages.mjs';

// Publishes each package that npm does not already hold at its current version.
//
// The npm CLI does the publish, and not a library, because the CLI is what
// exchanges the GitHub Actions OIDC token for npm credentials. npm trusted
// publishing needs npm 11.5.1 or later.

async function run() {
  // A recovery build runs in a detached checkout of the tag. Read the
  // publishing branch from the original checkout containing this script.
  const { stdout: branchName } = await execa(
    'git',
    ['rev-parse', '--abbrev-ref', 'HEAD'],
    { cwd: import.meta.dirname }
  );
  // The publish workflow runs for main and for beta. A version from beta is a
  // pre-release, and it goes under the `beta` tag so that `latest` stays on
  // the last release of main.
  const distTag = branchName === 'main' ? 'latest' : 'beta';

  console.log(`Publishing from ${branchName} under the "${distTag}" tag`);

  const packages = await getPublishablePackages();
  const published = [];
  const skipped = [];
  const failures = new Map();

  for (const { entry, requires } of publicationPlan(packages)) {
    const { name, dir, manifest } = entry;
    const { version } = manifest;

    if (await isPublished(name, version)) {
      console.log(`Skipping ${name}@${version}: the registry holds it already`);
      skipped.push(`${name}@${version}`);
      continue;
    }

    const blocked = requires.filter((dependency) => failures.has(dependency));
    if (blocked.length) {
      console.error(
        `Cannot publish ${name}@${version} until npm has ${blocked.join(', ')}`
      );
      failures.set(name, `${name}@${version}`);
      continue;
    }

    console.log(`Publishing ${name}@${version}...`);

    try {
      await execa(
        'npm',
        ['publish', '--provenance', '--access', 'public', '--tag', distTag],
        { cwd: dir, stdio: 'inherit' }
      );
      published.push(`${name}@${version}`);
    } catch (error) {
      // Every package is reported, so one broken package does not hide the
      // state of the others.
      console.error(
        `Failed to publish ${name}@${version}:`,
        error.shortMessage ?? error
      );
      failures.set(name, `${name}@${version}`);
    }
  }

  console.log(`Published: ${published.length ? published.join(', ') : 'none'}`);
  console.log(`Skipped: ${skipped.length ? skipped.join(', ') : 'none'}`);

  if (failures.size) {
    console.error(
      `::error::${failures.size} packages failed to publish. ` +
        'Start a new manual run on the same branch to recover missing packages from the release tag. Retrying the old run keeps its original commit.'
    );
    throw new Error(`Failed to publish: ${[...failures.values()].join(', ')}`);
  }

  console.log('Finished');
}

run().catch((err) => {
  console.error('Error encountered during package publish:', err);
  process.exit(1);
});
