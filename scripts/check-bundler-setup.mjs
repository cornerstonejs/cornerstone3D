// Builds the packages for the browser with webpack and Rspack, set up as the page
// "React, Vue, Angular, etc." of the docs says. Run AFTER building the packages.
//
// 1. Each configuration on the page builds the DICOM image loader, and the bundler
//    finds the decode worker and the binary of every decoder by itself.
// 2. Without it the build fails, and only for the Node modules that the page names.
//    When a decoder stops naming them, this says that the page can be shorter.
// 3. The packages that the page calls free of settings build without one.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

async function build(name, packages, config) {
  const path = mkdtempSync(join(tmpdir(), 'cs3d-bundler-'));
  try {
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
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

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
    assert.equal(count('.wasm'), 5, 'the binaries of five decoders');
    assert(count('.js') > 1, 'the decode worker is a file of its own');
  },
  async 'no setup'(name) {
    const { problems } = await build(name, loader, {});
    const missing = problems.map(
      (message) => /resolve '([^']+)'/.exec(message)?.[1] ?? message
    );
    assert.deepEqual(
      [...new Set(missing)].sort(),
      Object.keys(config.resolve.fallback).sort()
    );
  },
  async 'the other packages without a setup'(name) {
    assert.deepEqual((await build(name, others, {})).problems, []);
  },
};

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
  `The webpack and Rspack setup of the docs passes ${results.length} builds.`
);
