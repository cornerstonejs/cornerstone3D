import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = resolve(process.argv[2] || 'mobile-dist');
const packages = ['core', 'tools', 'metadata', 'utils'];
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

// The baseline: the same CT page built from released 5.29.5, which the
// workflow installs from npm into LEGACY_DIR. Served under /v5/.
const legacy = process.env.LEGACY_DIR;
if (legacy) {
  const modules = resolve(legacy, 'node_modules');
  await build({
    root,
    base: '/v5/',
    configFile: false,
    publicDir: false,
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
