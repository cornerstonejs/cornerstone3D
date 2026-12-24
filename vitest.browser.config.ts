import path from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import TimedSequencer from './scripts/ci/shards/vitestSequencer';

/**
 * A server without HTTP Range support, for the tests of a video: a POST to
 * `/whole-file/<name>` keeps the file, and each GET gets all of it with
 * status 200, whatever range the browser asks for.
 */
function wholeFileServer(): Plugin {
  const files = new Map<string, { type: string; body: Buffer }>();

  return {
    name: 'whole-file-server',
    configureServer(server) {
      server.middlewares.use('/whole-file', async (request, response) => {
        if (request.method === 'POST') {
          const chunks: Buffer[] = [];

          for await (const chunk of request) {
            chunks.push(chunk as Buffer);
          }
          files.set(request.url, {
            type: request.headers['content-type'],
            body: Buffer.concat(chunks),
          });
          response.end();
          return;
        }

        const file = files.get(request.url);

        response.writeHead(file ? 200 : 404, {
          'Content-Type': file?.type ?? 'text/plain',
          'Content-Length': file?.body.length ?? 0,
          'Cache-Control': 'no-store',
        });
        response.end(file?.body);
      });
    },
  };
}

export default defineConfig({
  plugins: [wholeFileServer()],
  // The compute worker of the tools imports this module, which no test file
  // imports: Vite would find it only when the worker loads, optimize it then
  // and reload the page, and the worker of a cold run never answered.
  optimizeDeps: {
    include: [
      '@dcmjs-org/core',
      '@dcmjs-org/legacy',
      '@dcmjs-org/dcmjs',
      '@kitware/vtk.js/Filters/General/ImageMarchingSquares',
      '@kitware/vtk.js/Rendering/Core/ImageResliceMapper/ResliceGeometryHelper',
      '@kitware/vtk.js/Rendering/OpenGL/OrderIndependentTranslucentPass',
      'itk-wasm',
      '@itk-wasm/morphological-contour-interpolation',
      // The decoders of the DICOM image loader and of its worker.
      '@cornerstonejs/codec-charls/decodewasmjs',
      '@cornerstonejs/codec-libjpeg-turbo-8bit/decodewasmjs',
      '@cornerstonejs/codec-libjxl/decodewasmjs',
      '@cornerstonejs/codec-openjpeg/decodewasmjs',
      '@cornerstonejs/codec-openjph/wasmjs',
      '@cornerstonejs/jpeg-lossless-decoder-js',
      'dicom-parser',
      'pako',
      // The runtime of the models. The tests bring their own model.
      'onnxruntime-web/webgpu',
    ],
  },
  resolve: {
    alias: {
      '@cornerstonejs/core': path.resolve(__dirname, 'packages/core/src'),
      '@cornerstonejs/tools': path.resolve(__dirname, 'packages/tools/src'),
      '@cornerstonejs/ai': path.resolve(__dirname, 'packages/ai/src'),
      '@cornerstonejs/metadata': path.resolve(
        __dirname,
        'packages/metadata/src'
      ),
      '@cornerstonejs/utils': path.resolve(__dirname, 'packages/utils/src'),
      '@cornerstonejs/nifti-volume-loader': path.resolve(
        __dirname,
        'packages/nifti-volume-loader/src'
      ),
      // The PolySeg worker imports this package, and CI runs this suite
      // without building the packages, as karma.conf.js does.
      '@cornerstonejs/polyseg-wasm': path.resolve(
        __dirname,
        'packages/polyseg-wasm/src'
      ),
    },
  },
  test: {
    include: ['tests/vitest-browser/**/*.browser.test.ts'],
    fileParallelism: false,
    // `--shard=1/5` splits by the time that the files take.
    sequence: { sequencer: TimedSequencer },
    // A wait ends as soon as it is true. One second, the default, is less than a
    // busy machine takes for a first draw, a worker or a decoder.
    expect: { poll: { timeout: 5000 } },
    // The longest cases draw for 5 s in software on a fast machine. The default,
    // 15 s, is too short for them on one that has other work.
    testTimeout: 30000,
    browser: {
      enabled: true,
      expect: {
        toMatchScreenshot: {
          resolveScreenshotPath: ({ arg, ext }) =>
            path.join('packages/core/test/groundTruth', `${arg}${ext}`),
        },
      },
      provider: playwright({
        ...(process.env.CS3D_TEST_CHROME === '1' && {
          launchOptions: {
            channel: 'chrome',
            args: [
              ...(process.env.CS3D_TEST_GPU === '1'
                ? [
                    '--enable-gpu',
                    ...(process.platform === 'darwin'
                      ? ['--use-angle=metal']
                      : []),
                  ]
                : [
                    '--use-angle=swiftshader',
                    '--enable-unsafe-swiftshader',
                    '--use-webgpu-adapter=swiftshader',
                  ]),
              '--enable-unsafe-webgpu',
              '--disable-dawn-features=disallow_unsafe_apis',
              '--enable-dawn-features=allow_unsafe_apis',
              ...(process.env.VITE_PREVIEW_BENCH === '1'
                ? ['--enable-precise-memory-info', '--js-flags=--expose-gc']
                : []),
            ],
          },
        }),
        contextOptions: {
          deviceScaleFactor: Number(process.env.CS3D_TEST_DPR ?? 1),
        },
      }),
      headless: true,
      viewport: {
        width: 500,
        height: 500,
      },
      // CI runs Chromium. `CS3D_TEST_BROWSER=webkit` runs a file in the engine of
      // Safari, after `playwright install webkit`.
      instances: [
        {
          browser: (process.env.CS3D_TEST_BROWSER ?? 'chromium') as
            | 'chromium'
            | 'firefox'
            | 'webkit',
        },
      ],
    },
  },
});
