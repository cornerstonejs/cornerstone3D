import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import webpack from 'webpack';

// Only in portability runs. Apply to the page and every worker, once per
// realm. The release package and the normal timing bundle stay untouched.
function probeSIMD(mode) {
  if (globalThis.__polySegProbed) return;
  globalThis.__polySegProbed = true;
  WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
    construct(target, args) {
      const kernel = WebAssembly.Module.exports(args[0]).some(
        ({ name }) => name === 'smoothVertices'
      );
      if (kernel && mode === 'off') {
        console.debug('PolySeg SIMD disabled');
        throw new WebAssembly.LinkError('Simulated unavailable SIMD kernel');
      }
      const instance = Reflect.construct(target, args);
      if (kernel) console.debug('PolySeg SIMD active');
      return instance;
    },
  });
}

export async function bundle(directory, alias, simd) {
  const compiler = webpack({
    mode: 'production',
    plugins: simd
      ? [
          new webpack.BannerPlugin({
            raw: true,
            test: /\.js$/,
            banner: `(${probeSIMD.toString()})(${JSON.stringify(simd)});`,
          }),
        ]
      : [],
    entry: join(import.meta.dirname, 'conversions.js'),
    devtool: false,
    output: { path: directory, filename: 'main.js', publicPath: '/' },
    optimization: { minimize: false },
    resolve: { alias, fallback: { fs: false, path: false, url: false } },
    module: {
      rules: [
        { test: /\.wasm$/, type: 'asset/resource' },
        { test: /\.m?js$/, resolve: { fullySpecified: false } },
      ],
    },
    performance: { hints: false },
  });
  await new Promise((resolve, reject) => {
    compiler.run((error, stats) =>
      compiler.close(() => {
        if (error) return reject(error);
        if (stats.hasErrors())
          return reject(
            new Error(stats.toString({ all: false, errors: true }))
          );
        resolve();
      })
    );
  });
}

export async function serve(directory, routes) {
  for (const name of await readdir(directory)) {
    routes.set('/' + name, join(directory, name));
  }
  const server = createServer((req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(
        '<!doctype html><link rel="icon" href="data:,"><script src="/main.js"></script>'
      );
    }
    const file = routes.get(req.url);
    if (!file) return res.writeHead(404).end();
    res.setHeader(
      'Content-Type',
      file.endsWith('.js')
        ? 'application/javascript'
        : file.endsWith('.wasm')
          ? 'application/wasm'
          : 'application/octet-stream'
    );
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
