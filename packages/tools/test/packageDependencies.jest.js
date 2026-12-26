import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it } from '@jest/globals';

const packages = resolve(__dirname, '../..');
const manifest = (name) =>
  JSON.parse(readFileSync(join(packages, name, 'package.json'), 'utf8'));

function sources(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);

    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sources(path);
    }

    return /\.ts$/.test(entry.name) && !/\.(spec|test|d)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** The packages that the source of a package loads at run time. */
function runtimeImports(name) {
  const found = new Set();

  for (const path of sources(join(packages, name, 'src'))) {
    const text = readFileSync(path, 'utf8');

    for (const [, type, source] of text.matchAll(
      /^(?:import|export)\s+(type\s+)?(?:(?:[\w$*\s,]|\{[^}]*\})+from\s+)?'([^'.][^']*)'/gm
    )) {
      if (!type) {
        const parts = source.split('/');

        found.add(parts.slice(0, source[0] === '@' ? 2 : 1).join('/'));
      }
    }
  }

  return [...found].sort();
}

/**
 * Yarn does not install the peers of a package. Each run-time import has to
 * come with the package, or with a package that the installation page names.
 */
describe('the packages that an installer without peers leaves out', () => {
  const page = readFileSync(
    join(packages, 'docs/docs/getting-started/installation.md'),
    'utf8'
  );
  // Without the tag or the version, as in `@cornerstonejs/core@beta`
  const named = [...page.matchAll(/^yarn add (.+)$/gm)].flatMap(([, list]) =>
    list.split(' ').map((name) => name.replace(/(.)@[^@/]+$/, '$1'))
  );
  const core = manifest('core');

  it.each(['core', 'tools'])('%s brings what it imports', (name) => {
    const { name: self, dependencies } = manifest(name);
    const imports = runtimeImports(name);

    expect(imports).toContain('@kitware/vtk.js');
    expect(
      imports.filter(
        (source) =>
          source !== self &&
          !(source in dependencies) &&
          !(source in core.dependencies) &&
          !named.includes(source)
      )
    ).toEqual([]);
  });

  it('the page names the peers of the packages that it names', () => {
    const metadata = manifest('metadata');

    expect(named).toEqual(
      expect.arrayContaining([
        metadata.name,
        ...Object.keys(metadata.peerDependencies),
      ])
    );
  });
});
