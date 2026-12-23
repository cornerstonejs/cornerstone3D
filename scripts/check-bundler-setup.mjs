// Follows the page "React, Vue, Angular, etc." of the docs with the built packages.
// Run AFTER building them.
//
// 1. Each webpack and Rspack configuration on the page builds the DICOM image loader,
//    and the bundler finds the decode worker and the binary of every decoder.
// 2. Each entry of `resolve.fallback` is needed: the build fails without it.
// 3. The packages that the page calls free of settings build without one.
// 4. For `wasmBasePath`: every decoder starts with a folder that holds the files of
//    the table on the page, and each of these files is needed.

import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rspack } from '@rspack/core';
import webpack from 'webpack';

const page = 'packages/docs/docs/getting-started/vue-angular-react-vite.md';
const text = readFileSync(page, 'utf8');
const bundlers = { webpack, rspack };
const loader = ['dicomImageLoader'];
const others = readdirSync('packages').filter(
  (name) => !['codemods', 'docs', ...loader].includes(name)
);

/** The configuration object that a titled code block of the page exports. */
async function example(title) {
  const block = text
    .split('```js title="' + title + '"\n')[1]
    ?.split('\n```')[0];
  assert(block, `${page} has no code block with the title ${title}`);
  const url = 'data:text/javascript,' + encodeURIComponent(block);
  return (await import(url)).default;
}

async function withFolder(use) {
  const path = mkdtempSync(join(tmpdir(), 'cs3d-bundler-'));
  try {
    return await use(path);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

const build = (name, packages, config) =>
  withFolder(async (path) => {
    const stats = await new Promise((done, fail) =>
      bundlers[name](
        {
          mode: 'production',
          devtool: false,
          performance: false,
          optimization: { minimize: false },
          ...config,
          entry: packages.map((folder) =>
            resolve('packages', folder, 'dist/esm/index.js')
          ),
          output: { path },
        },
        (error, result) => (error ? fail(error) : done(result))
      )
    );
    const { errors, warnings } = stats.toJson({ errors: true, warnings: true });
    return {
      problems: [...errors, ...warnings].map(({ message }) => message),
      files: readdirSync(path),
    };
  });

/** The rows of the table: the name of a file and the package that ships it. */
const table = [
  ...text.matchAll(/^\| `([^`]+\.wasm)` +\| `(@cornerstonejs\/[^`]+)`/gm),
].map(([, file, name]) => ({ file, name }));

/** The decoders of the loader that do not start with only these files. */
const decodersThatFail = (rows) =>
  withFolder(async (wasmBasePath) => {
    const loaderJson = pathToFileURL(
      resolve('packages/dicomImageLoader/package.json')
    );
    for (const { file, name } of rows)
      copyFileSync(
        join(dirname(findPackageJSON(name, loaderJson)), 'dist', file),
        join(wasmBasePath, file)
      );

    // Some decoders read a file in Node, others only know fetch.
    const { fetch } = globalThis;
    globalThis.fetch = async (path) =>
      new Response(readFileSync(path), {
        headers: { 'content-type': 'application/wasm' },
      });
    // A decoder without its file writes to the console.
    const { log, warn, error } = console;
    Object.assign(console, { log() {}, warn() {}, error() {} });

    const folder = resolve(
      'packages/dicomImageLoader/dist/esm/shared/decoders'
    );
    const failed = [];
    try {
      for (const file of readdirSync(folder)) {
        if (!file.endsWith('.js')) continue;
        // The query gives a new copy, as a decoder starts only once.
        const url = pathToFileURL(join(folder, file)) + '?' + wasmBasePath;
        const { initialize } = await import(url);
        await initialize?.({ wasmBasePath }).catch(() => failed.push(file));
      }
    } finally {
      globalThis.fetch = fetch;
      Object.assign(console, { log, warn, error });
    }
    return failed;
  });

const config = await example('webpack.config.mjs, rspack.config.mjs');
const next = (await example('next.config.mjs')).webpack({
  resolve: { fallback: { crypto: false } },
});
assert.equal(
  next.resolve.fallback.crypto,
  false,
  'Next.js keeps its fallbacks'
);

const checks = {
  async 'the setup of the page'(name) {
    const { problems, files } = await build(name, loader, config);
    assert.deepEqual(problems, []);
    const count = (end) => files.filter((file) => file.endsWith(end)).length;
    assert.equal(count('.wasm'), table.length, 'a binary for each table row');
    assert(count('.js') > 1, 'the decode worker is a file of its own');
  },
  async 'each entry of the setup'(name) {
    for (const entry of Object.keys(config.resolve.fallback)) {
      const { [entry]: _, ...fallback } = config.resolve.fallback;
      // The first error is all that this has to see, so webpack stops there.
      // Rspack 1.6 can crash when it stops while it still builds other modules.
      const setup = { bail: name === 'webpack', resolve: { fallback } };
      const fails = await build(name, loader, setup).then(
        ({ problems }) => problems.length > 0,
        () => true
      );
      assert(fails, `${entry} is not needed`);
    }
  },
  async 'the other packages without a setup'(name) {
    assert.deepEqual((await build(name, others, {})).problems, []);
  },
};

assert.deepEqual(
  await decodersThatFail(table),
  [],
  'With the files of the table these decoders do not start'
);
for (const row of table) {
  const failed = await decodersThatFail(table.filter((other) => other !== row));
  assert(failed.length, `Every decoder starts without ${row.file}`);
}

const results = await Promise.allSettled([
  ...Object.keys(bundlers).flatMap((name) =>
    Object.entries(checks).map(async ([title, check]) => {
      try {
        await check(name);
      } catch (error) {
        throw new Error(`${name}, ${title}: ${error.message}`);
      }
    })
  ),
  build('webpack', loader, next).then(({ problems }) =>
    assert.deepEqual(problems, [], 'next.config.mjs')
  ),
]);
const failures = results.filter(({ status }) => status === 'rejected');
for (const { reason } of failures) console.error(reason.message);
if (failures.length) process.exit(1);
console.log(
  `The webpack and Rspack setup of the docs passes ${results.length} checks, and the ${table.length} files of its table start all decoders.`
);
