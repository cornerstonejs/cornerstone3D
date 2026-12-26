/** @jest-environment node */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

/** Read the public source entries, including type-only and star exports.
 * The test also runs before the first build, without a dist directory. */
it('keeps the published package indexes and display entry points deliberate', () => {
  const root = resolve(__dirname, '../..');
  const entries = {};
  for (const dir of readdirSync(root).sort()) {
    const source = join(root, dir, 'src/index.ts');
    if (!existsSync(source)) continue;
    const manifest = JSON.parse(
      readFileSync(join(root, dir, 'package.json'), 'utf8')
    );
    if (!manifest.private && manifest.types) entries[manifest.name] = source;
  }
  const options = {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    noLib: true,
    allowJs: true,
    paths: Object.fromEntries(
      Object.entries(entries).map(([name, path]) => [name, [path]])
    ),
  };
  const host = ts.createCompilerHost(options);
  const exists = host.fileExists;
  host.fileExists = (path) => !path.includes('/node_modules/') && exists(path);
  const program = ts.createProgram(Object.values(entries), options, host);
  const checker = program.getTypeChecker();
  const sorted = (members) => members.map((member) => member.getName()).sort();
  const surface = {};
  for (const [name, path] of Object.entries(entries)) {
    const source = program.getSourceFile(path);
    const members = checker.getExportsOfModule(
      checker.getSymbolAtLocation(source)
    );
    surface[name] = sorted(members);
    if (name !== '@cornerstonejs/tools') continue;
    for (const member of members) {
      const key = member.getName();
      if (
        !['display', 'context', 'annotation', 'segmentation', 'Types'].includes(
          key
        )
      )
        continue;
      const symbol =
        member.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(member)
          : member;
      const api = checker.getTypeOfSymbolAtLocation(symbol, source);
      if (key === 'Types') {
        surface[key] = sorted(checker.getExportsOfModule(symbol));
        continue;
      }
      surface[key] = sorted(api.getProperties());
      const state = api.getProperty('state');
      if (state)
        surface[key + '.state'] = sorted(
          checker.getTypeOfSymbolAtLocation(state, source).getProperties()
        );
      if (key === 'context') {
        const factory = api.getProperty('forViewport');
        const method = checker.getTypeOfSymbolAtLocation(factory, source);
        surface['context.forViewport()'] = sorted(
          method.getCallSignatures()[0].getReturnType().getProperties()
        );
      }
    }
  }
  expect(surface).toMatchSnapshot();
});
