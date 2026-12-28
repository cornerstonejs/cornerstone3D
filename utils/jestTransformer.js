const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const babelJest = require('babel-jest').default;

/**
 * Transforms a file with Babel once, for every Jest project and for every
 * checkout of the repository on this computer.
 *
 * Jest keeps the transformed files of a project apart from those of another
 * one, and babel-jest puts the path of the checkout into its key. With a project
 * for each package, core, tools and vtk.js were compiled four times on average,
 * and again in each new git worktree.
 *
 * The result depends on the file, its path in the repository, the Babel
 * configuration in the root and the installed packages. Those make the key
 * here. A result that names the path of its checkout is not kept.
 */
const root = path.resolve(__dirname, '..');
const babel = babelJest.createTransformer({
  plugins: ['babel-plugin-transform-import-meta'],
});

const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const hash = (...parts) => {
  const sum = createHash('sha256');
  for (const part of parts) {
    sum.update(String(part)).update('\0');
  }
  return sum.digest('hex');
};

/** What decides how a file is compiled, beside the file. */
const setup = hash(
  fs.readFileSync(__filename, 'utf8'),
  read('babel.config.js'),
  read('pnpm-lock.yaml'),
  JSON.stringify(JSON.parse(read('package.json')).browserslist),
  process.version
);

/**
 * Where the compiled files are kept. In CI it is the cache folder of Jest,
 * which the workflow saves. Elsewhere it is one folder for all checkouts, also
 * for a run that has a cache folder of its own.
 */
const folderOf = (options) =>
  process.env.CI
    ? path.join(options.config.cacheDirectory, 'every-project')
    : path.join(os.tmpdir(), 'cornerstone3D-jest');

/** The options without what belongs to one project. */
const forAnyProject = (options) => ({
  ...options,
  configString: '',
  config: { ...options.config, cwd: root, rootDir: root },
});

/**
 * The key of a file for all projects and checkouts, or undefined for a file that
 * must not be shared: code for a coverage report holds the full path of its
 * file, and a file outside of the repository has no path in it.
 */
function sharedKey(source, filename, options) {
  const inRepository = path.relative(root, filename);

  if (
    options.instrument ||
    inRepository.startsWith('..') ||
    path.isAbsolute(inRepository)
  ) {
    return undefined;
  }

  return hash(
    setup,
    inRepository.split(path.sep).join('/'),
    source,
    process.env.NODE_ENV,
    process.env.BABEL_ENV,
    options.supportsDynamicImport,
    options.supportsExportNamespaceFrom,
    options.supportsStaticESM,
    options.supportsTopLevelAwait
  );
}

const getCacheKey = (source, filename, options) =>
  sharedKey(source, filename, options) ??
  babel.getCacheKey(source, filename, forAnyProject(options));

module.exports = {
  canInstrument: true,
  getCacheKey,
  process(source, filename, options) {
    const key = getCacheKey(source, filename, options);
    const folder = path.join(folderOf(options), key.slice(0, 2));
    const file = path.join(folder, key);

    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // No project and no checkout needed this file before.
    }

    const { code, map } = babel.process(
      source,
      filename,
      forAnyProject(options)
    );
    const result = JSON.stringify({ code, map });

    // With coverage the key holds the checkout, so the path may be in the code.
    if (options.instrument || !result.includes(root)) {
      const partial = `${file}.${process.pid}`;

      // Another worker never finds half a file.
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(partial, result);
      fs.renameSync(partial, file);
    }

    return { code, map };
  },
};
