import { build } from 'vite';
import { resolve } from 'node:path';
const dir = 'scripts/ci/mobile';
await build({
  plugins: [
    {
      name: 'keep-tests',
      enforce: 'post',
      transform(code, id) {
        if (id.includes('.browser.test.ts') || id.endsWith('check-browser.ts'))
          return { code, moduleSideEffects: true };
      },
    },
  ],
  configFile: false,
  root: resolve(dir),
  logLevel: 'error',
  resolve: {
    alias: [
      { find: /^vitest$/, replacement: resolve(dir, 'suite.js') },
      ...['core', 'tools', 'metadata', 'utils'].map((p) => ({
        find: '@cornerstonejs/' + p,
        replacement: resolve('packages', p, 'src'),
      })),
    ],
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  worker: { format: 'es' },
  build: { target: ['safari17', 'chrome120'], outDir: resolve('mobile-dist') },
});
