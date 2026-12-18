import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const base = fileURLToPath(new URL('.', import.meta.url));
for (const v of ['v5', 'v6']) {
  const old = v === 'v5';
  const alias = Object.fromEntries(
    ['core', 'tools', 'metadata', 'utils'].map((p) => [
      '@cornerstonejs/' + p,
      old
        ? resolve(
            process.env.LEGACY_DIR,
            'node_modules/@cornerstonejs',
            p,
            'dist/esm'
          )
        : resolve('packages', p, 'src'),
    ])
  );
  if (old)
    alias['@kitware/vtk.js'] = resolve(
      process.env.LEGACY_DIR,
      'node_modules/@kitware/vtk.js'
    );
  await build({
    configFile: false,
    root: base,
    base: '/' + v + '/',
    logLevel: 'error',
    resolve: { alias },
    define: { LEGACY: String(old), 'process.env.NODE_ENV': '"production"' },
    worker: { format: 'es' },
    build: {
      target: ['safari17', 'chrome115'],
      outDir: resolve(process.env.CT_DIST, v),
      emptyOutDir: true,
    },
  });
}
