---
id: vue-angular-react-etc
title: 'React, Vue, Angular, etc.'
summary: Guide for integrating Cornerstone3D with popular frontend frameworks, including configuration examples for Vite, webpack and Rspack with troubleshooting tips
---

Here are some examples of how to use Cornerstone3D with React, Vue, Angular, and Vite-based frameworks.

**Example repositories:**

- [Cornerstone3D with Vite + React](https://github.com/cornerstonejs/vite-react-cornerstone3d)
- [Cornerstone3D with Vite + Vue](https://github.com/cornerstonejs/vue-cornerstone3d)
- [Cornerstone3D with Angular](https://github.com/cornerstonejs/angular-cornerstone3d)
  - [Community maintained project](https://github.com/yanqzsu/ng-cornerstone)
- [Cornerstone3D with Next.js](https://github.com/cornerstonejs/nextjs-cornerstone3d)

---

## Setup and install

### Prerequisites

- **Node.js** (e.g. 18+ or 20+ depending on the template)
- **npm** or **yarn**

### Vue (Vite)

1. Clone or create a Vite + Vue project and install dependencies:

   ```bash
   npm install
   # or: yarn
   ```

2. **Required setup:**
   - **Vite config:** Use `@originjs/vite-plugin-commonjs` for `dicom-parser`, set `optimizeDeps.exclude: ['@cornerstonejs/dicom-image-loader']`, `optimizeDeps.include: ['dicom-parser']`, and `worker: { format: 'es' }`. See [Vite basic setup](#basic-setup) below.
   - **Subpath:** For running under a subpath (e.g. `/subpath/`), set `base` from `process.env.BASE_PATH` and use scripts like `dev:subpath` / `build:subpath` that set `BASE_PATH=/subpath/`. The Vue template uses `cross-env` for this.
   - **Codec WASM:** Vite resolves the codec binaries on its own, so nothing is required here. Optionally set `init({ wasmBasePath })` to serve them from a location you choose, e.g. a CDN — see [Codec WASM location](#codec-wasm-location).

3. **How to run:**
   - **Dev (root):** `npm run dev` → open http://localhost:5173/
   - **Build (root):** `npm run build` → output in `dist/`
   - **Preview (root):** `npm run preview` → open http://localhost:4173/
   - **Dev (subpath):** `npm run dev:subpath` → open http://localhost:5173/subpath/
   - **Build (subpath):** `npm run build:subpath` then `npm run preview:subpath` (or use `npm run dev:subpath` to test).

### Angular

1. Install dependencies (this runs **postinstall** scripts that set up the build):

   ```bash
   npm install
   ```

2. **Required setup:**
   - **Postinstall / prebuild:** The project uses scripts to create Node stubs (`fs`/`path`) for the browser build and to bundle the DICOM image loader worker and copy codec WASM. These run on `npm install` and before `npm run build` (via `prebuild`). The **preview** script runs them before building so the production bundle has the worker and codecs.
   - **Serve:** In development, `@cornerstonejs/dicom-image-loader` is excluded from prebundle so the worker loads correctly.
   - **Codec WASM:** Required here, unlike the Vite templates — the `application` builder uses esbuild, which does not resolve the codecs' bare specifiers. Point the loader at the copied binaries with `init({ wasmBasePath })`; see [Codec WASM location](#codec-wasm-location).
   - **Assets:** Codec `.wasm` files are copied from `node_modules` into the build via `angular.json` assets; the worker is generated into `public/cs-dicom-loader/` (and that folder is typically gitignored).

3. **How to run:**
   - **Dev (root):** `npm start` or `npm run dev` → open http://localhost:4200/
   - **Build (root):** `npm run build` → output in `dist/angular-vite-6/`
   - **Preview (root):** `npm run preview` → builds then serves at http://localhost:4201/ (use this if the dev server doesn’t load images correctly).
   - **Dev (subpath):** `npm run dev:subpath` → open http://localhost:4200/subpath/
   - **Build (subpath):** `npm run build:subpath` → then run the preview script or serve `dist/angular-vite-6/browser` with the app under `/subpath/`.
   - **Preview (subpath):** `npm run preview:subpath` → builds for subpath then serves at http://localhost:4202/.

   For production, deploy the contents of `dist/angular-vite-6/browser` and serve it at `/` or at your subpath.

### React (Vite)

1. Install dependencies:

   ```bash
   npm install
   # or: yarn
   ```

2. **Required setup:**
   - **Vite config:** Same as Vue: CommonJS plugin for `dicom-parser`, exclude `@cornerstonejs/dicom-image-loader` from `optimizeDeps`, include `dicom-parser`, and `worker: { format: 'es' }`. Optionally use a Cornerstone WASM plugin or `base` for subpath.
   - **Subpath:** Set `base: '/subpath/'` in `vite.config.ts` (or from env) for build/preview under a subpath.
   - **Codec WASM:** Vite resolves the codec binaries on its own, so nothing is required here. Optionally set `init({ wasmBasePath })` to serve them from a location you choose, e.g. a CDN — see [Codec WASM location](#codec-wasm-location).

3. **How to run:**
   - **Dev (root):** `npm run dev` → open http://localhost:5173/
   - **Build:** `npm run build` → output in `dist/`
   - **Preview (root):** `npm run preview` → open http://localhost:4173/
   - **Subpath:** Set `base: '/subpath/'` in config, then build and preview (or run dev with that base) and open the app at `http://localhost:5173/subpath/` or the preview URL with `/subpath/`.

**Quick reference:**

| Framework    | Install       | Dev (root)    | Build           | Preview / prod-like                    |
| ------------ | ------------- | ------------- | --------------- | -------------------------------------- |
| Vue (Vite)   | `npm install` | `npm run dev` | `npm run build` | `npm run preview`                      |
| Angular      | `npm install` | `npm start`   | `npm run build` | `npm run preview` (builds then serves) |
| React (Vite) | `npm install` | `npm run dev` | `npm run build` | `npm run preview`                      |

For subpath, use the `dev:subpath` / `build:subpath` / `preview:subpath` scripts where available (Vue, Angular) or set `base` in Vite config (React/Vue).

---

## Codec WASM location

Each decoder locates its WASM binary with a bare `@cornerstonejs/codec-...` specifier inside `new URL(..., import.meta.url)`. Whether that needs any setup from you depends on the bundler:

| Bundler               | Behavior                                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| webpack 5, Rspack     | Resolves the specifier through the package `exports` map and emits the binary as an asset. Nothing to do.      |
| Vite / Rollup (build) | Same: resolves and emits the binary (or inlines it, when under the asset inline limit). Nothing to do.         |
| esbuild               | Does **not** resolve it. `new URL(...)` is treated as ordinary code, so the bare specifier survives the build. |

Angular's `application` builder is esbuild-based, so Angular applications are the common case that needs configuration. In Vite, keep `@cornerstonejs/dicom-image-loader` out of dev-time dependency optimization (the `optimizeDeps.exclude` above), because prebundling runs esbuild — that is the same limitation seen from the dev server.

When the specifier is not resolved, the request goes to a path that does not exist — usually answered by the SPA fallback, which surfaces as:

```
CompileError: WebAssembly.instantiate(): expected magic word 00 61 73 6d, found 3c 21 64 6f
```

(`3c 21 64 6f` is `<!do` — the decoder received `index.html` instead of a binary.)

Serve the binaries yourself and point the loader at them with `wasmBasePath`:

```js
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';

dicomImageLoaderInit({
  wasmBasePath: '/assets/cs-wasm/',
});
```

Reach for this when your bundler does not resolve the specifiers (esbuild, so Angular), or when you want the binaries served from a location you control — a CDN, or a path that suits a subpath deployment — regardless of bundler.

That is a single root for every codec — there is no per-codec option. The directory must contain these binaries under their published names, without subfolders. Copy them at build time out of the `dist` directory of each codec package. If one is missing, only the images of its codec fail:

| File                           | Copy from                                 |
| ------------------------------ | ----------------------------------------- |
| `charlswasm_decode.wasm`       | `@cornerstonejs/codec-charls`             |
| `libjpegturbowasm_decode.wasm` | `@cornerstonejs/codec-libjpeg-turbo-8bit` |
| `openjpegwasm_decode.wasm`     | `@cornerstonejs/codec-openjpeg`           |
| `openjphjs.wasm`               | `@cornerstonejs/codec-openjph`            |
| `jpegxlwasm_decode.wasm`       | `@cornerstonejs/codec-libjxl`             |

For a **subpath** deployment, include the base path. Deriving it from the document keeps one build working at any mount point:

```js
dicomImageLoaderInit({
  wasmBasePath: new URL('assets/cs-wasm/', document.baseURI).href,
});
```

A relative `wasmBasePath` resolves against the decode worker's location, and an absolute path or full URL (e.g. a CDN) is used as given. When the option is unset, the default `import.meta.url` resolution applies, which is what unbundled and script-tag usage relies on.

The path is system-wide rather than loader-specific, so it is also where `@cornerstonejs/ai` looks for the ONNX Runtime binaries — copy `onnxruntime-web/dist` into the same directory and there is nothing further to configure. With no `wasmBasePath` set, those binaries are expected in `ort/` under the application's base, which is taken from `PUBLIC_URL` (`window.PUBLIC_URL`, `window.config.path` or the build-time `process.env.PUBLIC_URL`) and defaults to the server root.

A **subpath** deployment therefore has to declare one of the two. `onnxruntime-web@1.17` exports only its JavaScript entry points, so its binaries cannot be located relative to the module that loads them the way the codecs' can — there is no base to derive and nothing to fall back to. Set `wasmBasePath`, or set `PUBLIC_URL` to where the application is mounted. Either way the location stops depending on the route the user happens to be on.

### Core's WebAssembly module and a Content-Security-Policy

Core contains a 3.4 KB WebAssembly SIMD module that speeds up slice sampling on the CPU, which the default plane path uses. It is embedded in the JavaScript, so there is no file to copy and `wasmBasePath` plays no part. Under a Content-Security-Policy, add `'wasm-unsafe-eval'` to `script-src`; it allows WebAssembly only, not JavaScript `eval`. Without it, or in a browser without WebAssembly SIMD (Safari before 16.4), the same pictures come from the JavaScript path, which can be slower, and the browser records one CSP violation. The module reserves 640 KiB of memory on first use.

---

## Vite

### Basic Setup

The following is an example of a Vite configuration for a vite-based project that works with cornerstone3D.

```javascript
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteCommonjs } from '@originjs/vite-plugin-commonjs';

export default defineConfig({
  plugins: [
    react(),
    // for dicom-parser
    viteCommonjs(),
  ],
  // seems like only required in dev mode
  optimizeDeps: {
    exclude: ['@cornerstonejs/dicom-image-loader'],
    include: ['dicom-parser'],
  },
  worker: {
    format: 'es',
  },
});
```

:::note
This configuration is for basic usage of cornerstone3D tools, no polySeg and no labelmap interpolation
:::

The plugin and `optimizeDeps` are for the dev server. A production build with Vite 8
needs only `worker: { format: 'es' }`, also for PolySeg, labelmap interpolation and
NIfTI files. Vite then finds all workers and WebAssembly files by itself.

### Advanced Setup

#### PolySeg

If you need to use polyseg to convert between segmentation representations, you can add the following as a dependency and initialize the cornerstoneTools with the following configuration:

```bash
npm install @cornerstonejs/polymorphic-segmentation
```

```js
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
import { init } from '@cornerstonejs/tools';

await init({
  addons: {
    polySeg,
  },
});
```

The add-on brings in `@cornerstonejs/polyseg-wasm`. The worker loads it on
the first native conversion. Keep both packages out of Vite dependency
prebundling so the module URL stays relative to its WebAssembly asset.

PolySeg ships one WASM file. When converting a labelmap to a surface, it
tries SIMD for mesh smoothing. If the browser or CPU cannot run that code,
PolySeg automatically uses the same smoothing algorithm without SIMD.
This needs no configuration, extra download or cross-origin isolation.

```js
export default defineConfig({
  assetsInclude: ['**/*.wasm'],
  plugins: [
    react(),
    // for dicom-parser
    viteCommonjs(),
  ],
  // seems like only required in dev mode
  optimizeDeps: {
    exclude: [
      '@cornerstonejs/dicom-image-loader',
      '@cornerstonejs/polymorphic-segmentation',
      '@cornerstonejs/polyseg-wasm',
    ],
    include: ['dicom-parser'],
  },
  worker: {
    format: 'es',
  },
});
```

#### Labelmap Interpolation

you need to add the following to your vite config:

```bash
npm install @cornerstonejs/labelmap-interpolation
```

and then you need to edit the vite config to include the following:

```js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteCommonjs } from '@originjs/vite-plugin-commonjs';

export default defineConfig({
  assetsInclude: ['**/*.wasm'],
  plugins: [
    react(),
    // for dicom-parser
    viteCommonjs(),
  ],
  // seems like only required in dev mode
  optimizeDeps: {
    exclude: [
      '@cornerstonejs/dicom-image-loader',
      '@cornerstonejs/polymorphic-segmentation',
      '@cornerstonejs/polyseg-wasm',
      '@cornerstonejs/labelmap-interpolation',
    ],
    include: ['dicom-parser'],
  },
  worker: {
    format: 'es',
  },
});
```

## Webpack and Rspack

### DICOM image loader

`@cornerstonejs/dicom-image-loader` needs one setting. Its decoders for JPEG,
JPEG-LS, JPEG 2000 and HTJ2K name the Node modules `fs` and `path`. A browser
never runs that code, but the build stops with `Can't resolve 'fs'` and
`Can't resolve 'path'`. Turn both off, one of them is not enough:

```js title="webpack.config.mjs, rspack.config.mjs"
export default {
  // Add your entry, output and other settings.
  resolve: {
    fallback: { fs: false, path: false },
  },
};
```

In a Next.js application that builds with webpack, add them to what Next.js sets:

```js title="next.config.mjs"
/** @type {import('next').NextConfig} */
const nextConfig = {
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
    };

    return config;
  },
};

export default nextConfig;
```

This is for webpack 5 and Rspack only. Vite needs no such setting. The other
Cornerstone3D packages do not need it either.

### Workers and WebAssembly

Both bundlers find the workers and the `.wasm` files by themselves, also those of
[PolySeg](#polyseg) and [labelmap interpolation](#labelmap-interpolation). You need
no plugin and no rule for them.

Labelmap interpolation also downloads its ITK files from a public CDN when it first
runs, with every bundler. To serve them yourself, copy the folder `dist/pipelines` of
`@itk-wasm/morphological-contour-interpolation` into your public files, and pass
its absolute URL as `configuration.pipelinesBaseUrl` to `interpolate`.

## Troubleshooting

### 1. PolySeg worker assets

Remove any old `@icr/polyseg-wasm` entries from `worker.rollupOptions.external`.
Let the bundler include the new worker dependency. When the worker fetches
a separate `.wasm` asset, serve that file as `application/wasm` under the
same deployment base path as the other build assets.

### 2. Path Resolution Issues with @cornerstonejs/core

If you encounter the error "No known conditions for "./types" specifier in "@cornerstonejs/core" package" during build (while development works fine), add the following alias to your Vite configuration:

```javascript
resolve: {
  alias: {
    '@': fileURLToPath(new URL('./src', import.meta.url)),
    '@root': fileURLToPath(new URL('./', import.meta.url)),
    "@cornerstonejs/core": fileURLToPath(new URL('node_modules/@cornerstonejs/core/dist/esm', import.meta.url)),
  },
},
```

### 3. Tool Name Minification Issues

If you experience issues with tool names being minified (e.g., LengthTool being registered as "FE"), you can prevent minification by adding:

```javascript
build: {
  minify: false,
}
```

:::note
These solutions have been tested primarily on macOS but may also apply to other operating systems. If you're using Vuetify or other Vue frameworks, these configurations might need to be adjusted based on your specific setup.
:::

### 4. Webpack

See [Webpack and Rspack](#webpack-and-rspack) for the setup.

If you previously used

`noParse: [/(codec)/],`

to avoid parsing codecs in your webpack module, remove that line. The cornerstone3D library now includes the codecs as an ES module.

A rule for `.wasm` files with `type: 'asset/resource'` is no longer needed. It can stay.

### 5. Svelte + Vite

Similar to the configuration above, use the CommonJS plugin converting commonjs to esm. Otherwise, it will be pending at `await viewport.setDisplaySets({ displaySetId });`, the image will not be rendered.

```javascript
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { viteCommonjs } from '@originjs/vite-plugin-commonjs';

export default defineConfig({
  plugins: [svelte(), viteCommonjs()],
  optimizeDeps: {
    exclude: ['@cornerstonejs/dicom-image-loader'],
    include: ['dicom-parser'],
  },
});
```

:::note Tip
If you are using `sveltekit`, and config like `plugins: [ sveltekit(), viteCommonjs() ]`, `viteCommonjs()` may not work.
Try replace `sveltekit` with `vite-plugin-svelte` and it will work.
