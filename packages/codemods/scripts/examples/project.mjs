import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { babelParse, MagicString } from '@vue/compiler-sfc';
import babel from '@babel/traverse';
import { migrateViewer, migrateSelector } from './viewer.mjs';
import { shareSeries } from './series.mjs';
import { surfaceConversion } from './surface.mjs';

const version = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
).version;
const core = '@cornerstonejs/core';
const tools = '@cornerstonejs/tools';
const addon = '@cornerstonejs/polymorphic-segmentation';
const terser = 'rollup-plugin-terser';
const metadata = '@cornerstonejs/metadata';
const releasePackages = [
  core,
  tools,
  '@cornerstonejs/dicom-image-loader',
  '@cornerstonejs/nifti-volume-loader',
  metadata,
  addon,
];

export function exampleProject(targets, options) {
  const [root] = targets;
  if (
    targets.length !== 1 ||
    options.registry ||
    options.markdown ||
    (options.steps && options.steps !== 'all') ||
    !lstatSync(root).isDirectory()
  ) {
    throw new Error(
      '--example-project expects one project directory and the full built-in workflow'
    );
  }
  const manifest = join(root, 'package.json');
  const stat = lstatSync(manifest);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new Error('Expected an unlinked package.json file');
  const original = readFileSync(manifest, 'utf8');
  const pkg = JSON.parse(original);
  const deps = pkg.dependencies;
  const next = Boolean(deps?.next);
  if (
    pkg.private !== true ||
    !deps?.react ||
    !deps[core] ||
    !(next || pkg.devDependencies?.vite || deps.vite)
  ) {
    throw new Error(
      'Expected a private Next.js or Vite React example with Cornerstone dependencies'
    );
  }
  for (const name of releasePackages) {
    const current = deps[name];
    if (
      current &&
      current !== version &&
      !/^[~^]?[2-5]\.\d+\.\d+$/.test(current)
    ) {
      throw new Error(
        `Unsupported example dependency ${name}@${current}. Expected a 2.x–5.x version or ${version}`
      );
    }
  }
  const sources = (next ? ['app', 'lib', 'src'] : ['src'])
    .map((dir) => join(root, dir))
    .filter(existsSync);
  if (
    !sources.length ||
    sources.some((path) => !lstatSync(path).isDirectory())
  ) {
    throw new Error('Expected local src or app source directories');
  }
  // The legacy Vite example declares a Rollup 2 peer alongside Rollup 4.
  // Keep the plugin if any script, build config or source still mentions it.
  const dev = pkg.devDependencies;
  const unusedTerser =
    !next &&
    pkg.name === 'vite-react-cornerstone-3d' &&
    dev?.[terser] === '^7.0.2' &&
    /^\^?4\./.test(dev.rollup) &&
    !JSON.stringify(pkg.scripts ?? {}).includes(terser) &&
    readdirSync(root)
      .filter((file) => /\.[mc]?[jt]s$/.test(file))
      .every((file) => {
        const path = join(root, file);
        return (
          lstatSync(path).isFile() &&
          !readFileSync(path, 'utf8').includes(terser)
        );
      });
  return { sources, manifest, original, pkg, unusedTerser };
}

function parse(file, source) {
  let ast;
  try {
    ast = babelParse(source, {
      sourceType: 'unambiguous',
      plugins: [/\.[jt]sx$/.test(file) && 'jsx', 'typescript'].filter(Boolean),
    });
  } catch (error) {
    throw new Error(`Cannot parse ${file}. ${error.message}`);
  }
  const calls = [];
  const elements = [];
  const identifiers = new Set();
  let program;
  babel.default(ast, {
    Identifier(path) {
      identifiers.add(path.node.name);
    },
    Program(path) {
      program = path;
    },
    CallExpression(path) {
      calls.push(path);
    },
    JSXElement(path) {
      elements.push(path);
    },
  });
  const code = new MagicString(source);
  function insertImport(name, from, namespace = false) {
    const existing = Object.values(program.scope.bindings).find(
      ({ path }) =>
        path.parent.source?.value === from &&
        path.parent.importKind !== 'type' &&
        path.node.importKind !== 'type' &&
        (namespace
          ? path.isImportNamespaceSpecifier()
          : path.isImportSpecifier() && path.node.imported.name === name)
    );
    if (
      existing &&
      calls.every(
        (call) => call.scope.getBinding(existing.identifier.name) === existing
      )
    )
      return existing.identifier.name;
    const local = identifiers.has(name)
      ? program.scope.generateUidIdentifier(name).name
      : name;
    const specifier = namespace
      ? '* as ' + local
      : '{ ' + name + (name === local ? '' : ' as ' + local) + ' }';
    const first = program
      .get('body')
      .find((path) => path.isImportDeclaration());
    code.appendLeft(
      first?.node.start ?? program.node.directives.at(-1)?.end ?? 0,
      `import ${specifier} from '${from}';\n`
    );
    return local;
  }
  return { file, program, calls, elements, source, code, insertImport };
}

export function upgradeExample(project, files, metrics) {
  const changes = new Map();
  const entries = [];
  const record = (file, rule) =>
    entries.push({ file, rule, metric: metrics.rewritten, line: 1, count: 1 });
  const components = [...files]
    .filter(([name]) => /\.[jt]sx?$/.test(name))
    .map(([file, text]) => parse(file, text));
  const conversions = components.map(surfaceConversion).filter(Boolean);
  const initializers = components.flatMap((doc) =>
    doc.calls
      .filter((call) => call.get('callee').referencesImport(tools, 'init'))
      .map((call) => ({ doc, call }))
  );
  // tools.init is a singleton. A different page can win the first initialization.
  const polySeg =
    conversions.length > 0 &&
    initializers.length > 0 &&
    initializers.every(({ call }) => call.node.arguments.length === 0);
  if (polySeg) {
    for (const apply of conversions) apply();
    const names = new Map();
    for (const { doc, call } of initializers) {
      if (!names.has(doc))
        names.set(doc, doc.insertImport('polySeg', addon, true));
      doc.code.appendLeft(
        call.node.end - 1,
        `{ addons: { polySeg: ${names.get(doc)} } }`
      );
    }
  }
  for (const doc of components) migrateViewer(doc);
  shareSeries(components);
  const hasNiftiViewer = components.some(
    (doc) => doc.nifti && doc.file.endsWith('/Nifti.tsx')
  );
  for (const doc of components) {
    if (hasNiftiViewer && !project.pkg.dependencies.next) migrateSelector(doc);
    const output =
      doc.nifti || doc.mask ? cleanImports(doc) : doc.code.toString();
    if (output !== doc.source) {
      changes.set(doc.file, output);
      record(
        doc.file,
        doc.mask
          ? 'Register PolySeg and convert the shared labelmap in the surface viewport'
          : doc.nifti
            ? 'Open the first NIfTI time point and release its display set on unmount'
            : doc.volume
              ? 'Mount the example volume and release viewer resources on unmount'
              : doc.file.endsWith('/main.tsx')
                ? 'Expose the NIfTI example with ?nifti'
                : 'Share initialization for the example viewers'
      );
    }
  }
  const { pkg, original, unusedTerser } = project;
  const deps = pkg.dependencies;
  if (
    unusedTerser &&
    ![...files.values()].some((text) => text.includes(terser))
  )
    delete pkg.devDependencies[terser];
  for (const name of releasePackages) {
    if (deps[name] || name === metadata || (name === addon && polySeg))
      deps[name] = version;
  }
  const changed = JSON.stringify(pkg) !== JSON.stringify(JSON.parse(original));
  if (changed)
    record(
      'package.json',
      'Align example dependencies with the migration package'
    );
  changes.set(
    'package.json',
    changed
      ? JSON.stringify(pkg, null, original.match(/\n([ \t]+)"/)?.[1] ?? 2) +
          (original.endsWith('\n') ? '\n' : '')
      : original
  );
  return { changes, metrics: entries };
}

function cleanImports(doc) {
  const { program, code, source } = parse(doc.file, doc.code.toString());
  for (const binding of Object.values(program.scope.bindings)) {
    if (
      binding.referenced ||
      (binding.kind !== 'module' && !binding.path.isImportSpecifier())
    )
      continue;
    const { node, parent } = binding.path;
    if (
      parent.source?.value === core &&
      ['Types', 'volumeLoader', 'utilities'].includes(node.imported?.name)
    ) {
      const next = parent.specifiers[parent.specifiers.indexOf(node) + 1];
      if (parent.specifiers.length === 1) code.remove(parent.start, parent.end);
      else if (next) code.remove(node.start, next.start);
      else code.remove(source.lastIndexOf(',', node.start), node.end);
    } else if (
      doc.nifti &&
      parent.source?.value === './lib/createImageIdsAndCacheMetaData' &&
      parent.specifiers.length === 1
    ) {
      code.remove(parent.start, parent.end);
    }
  }
  return code.toString();
}
