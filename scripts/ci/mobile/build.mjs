import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startupReporter } from './startup.mjs';
const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
// `--baseline` builds the 5.29.5 page alone, so that the workflow can build it
// in a step of its own whose failure does not stop the 6.0 run.
const baselineOnly = args.includes('--baseline');
const outDir = resolve(args.find((a) => !a.startsWith('--')) || 'mobile-dist');
const packages = ['core', 'tools', 'metadata', 'utils'];
const legacy = process.env.LEGACY_DIR;
if (baselineOnly && !legacy) throw Error('--baseline needs LEGACY_DIR');
if (!baselineOnly) {
  await build({
    root,
    configFile: false,
    publicDir: false,
    plugins: [
      {
        name: 'register-browser-tests',
        enforce: 'post',
        transform(code, id) {
          if (id.endsWith('.browser.test.ts'))
            return { code, moduleSideEffects: true };
        },
      },
      // A page that fails while it loads reports the error at once.
      startupReporter(root),
    ],
    resolve: {
      alias: [
        { find: /^vitest$/, replacement: resolve(root, 'suite.js') },
        ...packages.map((p) => ({
          find: '@cornerstonejs/' + p,
          replacement: resolve('packages', p, 'src'),
        })),
      ],
    },
    define: { LEGACY: 'false', 'process.env.NODE_ENV': '"production"' },
    worker: { format: 'es' },
    build: {
      outDir,
      emptyOutDir: false,
      target: ['safari17', 'chrome115'],
      rolldownOptions: {
        input: [
          resolve(root, 'index.html'),
          resolve(root, 'ct/index.html'),
          resolve(root, 'probe/index.html'),
        ],
      },
    },
  });
}

// The baseline: the same CT page built from released 5.29.5, which the
// workflow installs from npm into LEGACY_DIR. Served under /v5/.
if (legacy) {
  const modules = resolve(legacy, 'node_modules');
  await build({
    root,
    base: '/v5/',
    configFile: false,
    publicDir: false,
    plugins: [startupReporter(root, 'v5/')],
    resolve: {
      alias: [
        ...packages.map((p) => ({
          find: '@cornerstonejs/' + p,
          replacement: resolve(modules, '@cornerstonejs', p, 'dist/esm'),
        })),
        {
          find: '@kitware/vtk.js',
          replacement: resolve(modules, '@kitware/vtk.js'),
        },
      ],
    },
    define: { LEGACY: 'true', 'process.env.NODE_ENV': '"production"' },
    worker: { format: 'es' },
    build: {
      outDir: resolve(outDir, 'v5'),
      emptyOutDir: true,
      target: ['safari17', 'chrome115'],
      rolldownOptions: { input: [resolve(root, 'ct/index.html')] },
    },
  });
}
