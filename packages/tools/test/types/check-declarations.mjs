import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

// Compile every published path of the built packages as a strict application
// with `skipLibCheck: false`. This repository compiles without
// strictNullChecks, so its own build accepts a declaration that such an
// application refuses, for example a class that is wider than its base.

const packagesRoot = realpathSync(resolve('packages'));

function declarationsUnder(folder, prefix = '') {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? declarationsUnder(join(folder, entry.name), `${prefix}${entry.name}/`)
      : entry.name.endsWith('.d.ts')
        ? [prefix + entry.name.slice(0, -'.d.ts'.length)]
        : []
  );
}

/** The paths with types that the exports of a package serve. */
function publishedPaths(directory) {
  const { name, exports } = JSON.parse(
    readFileSync(join(directory, 'package.json'), 'utf8')
  );
  return Object.entries(exports ?? {}).flatMap(([path, target]) => {
    if (!target?.types) return [];
    const id = name + path.slice(1);
    if (!path.includes('*')) return [id];
    const folder = join(directory, target.types.split('*')[0]);
    // A path whose target is null is closed.
    return declarationsUnder(folder)
      .filter((star) => exports[path.replace('*', star)] !== null)
      .map((star) => id.replace('*', star));
  });
}

const paths = readdirSync(packagesRoot)
  .map((name) => join(packagesRoot, name))
  .filter((directory) => existsSync(join(directory, 'dist', 'esm')))
  .flatMap(publishedPaths);
if (!paths.length) throw new Error('Build the packages first');

const entry = resolve('packages/tools/test/types/every-path.ts');
const options = {
  strict: true,
  noEmit: true,
  skipLibCheck: false,
  // An application in a browser has no types of Node or of a test runner.
  types: [],
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  module: ts.ModuleKind.Preserve,
  target: ts.ScriptTarget.ES2022,
};
const host = ts.createCompilerHost(options);
const readFile = host.readFile;
host.readFile = (path) =>
  path === entry
    ? paths.map((id, n) => `export type * as m${n} from '${id}';`).join('\n')
    : readFile(path);
const program = ts.createProgram([entry], options, host);
// Other packages have errors of their own, which nobody can fix here.
const diagnostics = ts
  .getPreEmitDiagnostics(program)
  .filter(({ file }) => !file || file.fileName.startsWith(packagesRoot));
if (diagnostics.length) {
  console.error(ts.formatDiagnostics(diagnostics, host));
  process.exitCode = 1;
} else {
  console.log(
    `The declarations of ${paths.length} published paths pass strict checks.`
  );
}
