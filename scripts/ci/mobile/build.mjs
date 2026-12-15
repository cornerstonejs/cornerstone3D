import { build } from 'vite';
import { resolve } from 'node:path';
const dir = 'scripts/ci/mobile';
await build({
  plugins: [
    {
      // Retain the exact pixels that the assertions read. Leave the tests,
      // their ordering, and the production renderers unchanged.
      name: 'snapshot-pilot-frames',
      enforce: 'pre',
      transform(code, id) {
        function inject(from, to) {
          if (!code.includes(from))
            throw Error('Missing screenshot hook ' + from);
          code = code.replace(from, to);
        }
        if (id.endsWith('/smoothEdges.browser.test.ts')) {
          inject(
            'const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;',
            'const frame=ctx.getImageData(0, 0, canvas.width, canvas.height); window.keepFrame(frame);const bytes=frame.data;'
          );
          for (const stage of ['before', 'smooth', 'outline', 'restored']) {
            const draw = 'const ' + stage + ' = await draw();';
            inject(
              draw,
              'window.frameStage=renderMode+"-' + stage + '"; ' + draw
            );
          }
          return code;
        }
        if (id.endsWith('/viewportDisplayExample.browser.test.ts')) {
          inject(
            "const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);",
            "const frame=canvas.getContext('2d').getImageData(0, 0, width, height); window.keepFrame(frame); const {data}=frame;"
          );
          const poll = 'await expect.poll(paintedPixels).toBeGreaterThan(0);';
          inject(
            poll,
            'window.frameStage=backend+"-preview"; ' +
              poll +
              ' window.frameStage=null;'
          );
          return code;
        }
      },
    },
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
