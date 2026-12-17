import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = resolve(process.argv[2] || 'mobile-dist');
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
      ...['core', 'tools', 'metadata', 'utils'].map((p) => ({
        find: '@cornerstonejs/' + p,
        replacement: resolve('packages', p, 'src'),
      })),
    ],
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  worker: { format: 'es' },
  build: {
    outDir,
    emptyOutDir: false,
    target: ['safari17', 'chrome115'],
    rolldownOptions: {
      input: [resolve(root, 'index.html'), resolve(root, 'ct/index.html')],
    },
  },
});
