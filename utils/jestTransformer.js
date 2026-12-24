const fs = require('fs');
const path = require('path');
const babelJest = require('babel-jest').default;

/**
 * Transforms the files of every Jest project with Babel, each file once.
 *
 * Jest keeps the transformed files of a project apart from those of another
 * one. With a project for each package, core, tools and vtk.js were compiled
 * again for nearly every package that imports them: four times on average, and
 * that took most of the time of a run without a cache, as every run in CI is.
 * The result depends on the file and on `babel.config.js` in the root alone, so
 * the first project that needs a file writes it down for the others.
 */
const root = path.resolve(__dirname, '..');
const babel = babelJest.createTransformer({
  plugins: ['babel-plugin-transform-import-meta'],
});

/** The options without what belongs to one project. */
const forAnyProject = (options) => ({
  ...options,
  configString: '',
  config: { ...options.config, cwd: root, rootDir: root },
});

const getCacheKey = (source, filename, options) =>
  babel.getCacheKey(source, filename, forAnyProject(options));

module.exports = {
  canInstrument: true,
  getCacheKey,
  process(source, filename, options) {
    const folder = path.join(options.config.cacheDirectory, 'every-project');
    const file = path.join(folder, getCacheKey(source, filename, options));

    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // No project needed this file before.
    }

    const { code, map } = babel.process(
      source,
      filename,
      forAnyProject(options)
    );
    const partial = `${file}.${process.pid}`;

    // Another worker never finds half a file.
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(partial, JSON.stringify({ code, map }));
    fs.renameSync(partial, file);

    return { code, map };
  },
};
