const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const babelJest = require('babel-jest').default;

/**
 * Transforms a file with Babel, and keeps the result for every checkout of the
 * repository on this computer.
 *
 * Jest keeps the transformed files of a project under a name that holds the
 * path of the checkout, and babel-jest puts that path into its key too. So the
 * first run in each new git worktree compiled core, tools and vtk.js again,
 * though nearly all of those files are the same in every worktree.
 *
 * The result depends on the file, its path in the repository, the Babel
 * configuration and the installed packages. Those make the key here. A result
 * that names the path of its checkout is not kept.
 */
const root = path.resolve(__dirname, '..');
const babel = babelJest.createTransformer({
  plugins: ['babel-plugin-transform-import-meta'],
});

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

const hash = (...parts) => {
  const sum = createHash('sha256');
  for (const part of parts) {
    sum.update(String(part)).update('\0');
  }
  return sum.digest('hex');
};

const installed = hash(
  read(__filename),
  read(path.join(root, 'pnpm-lock.yaml')),
  process.version
);
const setups = new Map();

/** What decides how the files of a project are compiled, beside the files. */
function setupOf(projectRoot) {
  if (!setups.has(projectRoot)) {
    const parts = [installed];
    for (const folder of [root, projectRoot]) {
      parts.push(
        read(path.join(folder, 'babel.config.js')),
        read(path.join(folder, '.browserslistrc')),
        JSON.stringify(
          JSON.parse(read(path.join(folder, 'package.json')) || '{}')
            .browserslist
        )
      );
    }
    setups.set(projectRoot, hash(...parts));
  }
  return setups.get(projectRoot);
}

/**
 * The key of a file for all checkouts, or undefined for a file that must not be
 * shared: code for a coverage report holds the full path of its file, and a
 * file outside of the repository has no path in it.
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
    setupOf(options.config.rootDir),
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

module.exports = {
  canInstrument: true,
  getCacheKey(source, filename, options) {
    return (
      sharedKey(source, filename, options) ??
      babel.getCacheKey(source, filename, options)
    );
  },
  process(source, filename, options) {
    const key = sharedKey(source, filename, options);

    if (!key) {
      return babel.process(source, filename, options);
    }

    const folder = path.join(
      options.config.cacheDirectory,
      'cornerstone-transforms',
      key.slice(0, 2)
    );
    const file = path.join(folder, key);

    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // No checkout compiled this file yet.
    }

    const result = babel.process(source, filename, options);
    const { code, map } = result;

    if (!code.includes(root) && !JSON.stringify(map ?? null).includes(root)) {
      const partial = `${file}.${process.pid}`;

      // Another worker never finds half a file.
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(partial, JSON.stringify({ code, map }));
      fs.renameSync(partial, file);
    }

    return result;
  },
};
