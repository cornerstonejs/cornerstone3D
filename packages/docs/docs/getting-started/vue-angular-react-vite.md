---
id: vue-angular-react-etc
title: 'React, Vue, Angular, Next.js and bundlers'
summary: What Cornerstone3D needs from Vite, Angular, Next.js, webpack and Rspack, with its workers, WebAssembly files and add-ons, and example applications for each framework
---

# React, Vue, Angular, Next.js and bundlers

Cornerstone3D runs in any framework. Two things need your attention:

- **The bundler** has to find the workers and the WebAssembly files of the packages.
  This page has the setting for each bundler.
- **The component** has to open and close the viewer in the right order. See
  [Open and Close a Viewer](../how-to-guides/open-and-close-a-viewer.md).

| You use                                 | What you need                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| Vite: React, Vue, Svelte, plain scripts | [Dependency optimization](#vite) in development and ES module workers on Vite 5    |
| Next.js                                 | [A client component](#nextjs)                                                      |
| Angular                                 | [Worker entries and copied codec files](#angular)                                  |
| webpack 5, Rspack                       | [No special settings](#webpack-and-rspack)                                         |
| Another bundler                         | Check its [workers](#workers) and its [codec files](#codec-wasm-location) yourself |

## Examples

These repositories are small, complete applications. Their branch `beta` has
Cornerstone3D 6.0:

- [Next.js](https://github.com/cornerstonejs/nextjs-cornerstone3d/tree/beta): two
  pages, one with tools and one with a brush and a 3D surface
- [React](https://github.com/cornerstonejs/vite-react-cornerstone3d/tree/beta) with Vite,
  for a DICOMweb series and a NIfTI file
- [Vue](https://github.com/cornerstonejs/vue-cornerstone3d/tree/beta): one viewport
  with tools
- [Angular](https://github.com/cornerstonejs/angular-cornerstone3d/tree/beta): one
  viewport with tools

```bash
git clone --branch beta https://github.com/cornerstonejs/vue-cornerstone3d.git
```

For React, start from [the component of the how-to guide](../how-to-guides/open-and-close-a-viewer.md#react).

## Vite

Take the `optimizeDeps` of
[Set Up a Project](../tutorials/intro.md#2-configure-the-development-server), and put
it next to the plugin of your framework:

```js title="vite.config.js"
export default defineConfig({
  plugins: [vue()], // or react(), or svelte()
  optimizeDeps: {
    /* as in Set Up a Project */
  },
});
```

It is for the development server only. What goes wrong without a part of it:

| Without                            | You see                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `exclude` of the image loader      | `Worker failed`, and no image                                                 |
| `@cornerstonejs/metadata`          | On a cold start, Vite may report a missing default export from `loglevel`     |
| The decoders and `dicom-parser`    | `does not provide an export named 'default'`, and no image                    |
| `fast-deep-equal` and `seedrandom` | The images show, but [segment statistics](#workers) fail with `Worker failed` |

Vite 8 finds the workers and WebAssembly files in production, including those
of the [add-ons](#add-ons). On Vite 5, add `worker: { format: 'es' }` next to
`optimizeDeps`. The default IIFE format cannot split the decoder worker into
chunks.

To serve the application under a sub path, use Vite's `base`, for example
`vite build --base /viewer/`. The workers and the WebAssembly files follow it.

Vite 8 needs Node.js 20.19 or later in version 20, or 22.12 or later.

## Next.js

Next.js 16 with the App Router needs no Cornerstone-specific bundler settings.
Turbopack and webpack find the workers and WebAssembly files automatically.

- **Client component.** Put the viewer into a component that starts with
  `'use client'`, and call Cornerstone3D in an effect only. The packages can be
  imported on the server, so `next build` can prerender the page. To keep them out of
  the server, load the viewer with `next/dynamic` and `ssr: false`.
- **Sub path.** Set `basePath`. The workers and the WebAssembly files follow it.

## Angular

This is for Angular 22 with `@angular/build`. Angular bundles the workers of an
application, but not the workers inside a package. It also does not find the
WebAssembly files of a package. So the application does both:

1. **The decode worker.** Add a worker file, for example with
   `ng generate web-worker`. It only imports the worker of the image loader, by its
   path in `node_modules`:

   ```ts title="src/app/decode-image-frame.worker.ts"
   /// <reference lib="webworker" />
   import '../../node_modules/@cornerstonejs/dicom-image-loader/dist/esm/decodeImageFrameWorker.js';
   ```

2. **The codec files.** Copy the five files of [this table](#codec-wasm-location) with
   the `assets` of `angular.json`. For one of them:

   ```json
   {
     "glob": "charlswasm_decode.wasm",
     "input": "node_modules/@cornerstonejs/codec-charls/dist",
     "output": "codecs"
   }
   ```

3. **Start.** Tell the image loader about both:

   ```ts
   import { getWebWorkerManager, init as coreInit } from '@cornerstonejs/core';
   import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';

   coreInit();
   dicomImageLoaderInit({
     wasmBasePath: new URL('codecs/', document.baseURI).href,
   });

   // Replaces the worker that the image loader has just registered
   getWebWorkerManager().registerWorker(
     'dicomImageLoader',
     () =>
       new Worker(new URL('./decode-image-frame.worker', import.meta.url), {
         type: 'module',
       }),
     {
       overwrite: true,
       maxWorkerInstances: Math.ceil(navigator.hardwareConcurrency / 2),
     }
   );
   ```

4. **Segment statistics.** For `getStatistics` and other [compute tasks](#workers),
   add a second worker entry next to the decode worker. The import starts the worker's
   message handler.

   ```ts title="src/app/compute.worker.ts"
   /// <reference lib="webworker" />
   import '@cornerstonejs/tools/workers/compute';
   ```

   Pass its factory to your first call to the tools' `init`. Put the call in
   the file next to the worker entry so Angular can resolve the URL.

   ```ts title="src/app/init-cornerstone.ts"
   import { init as toolsInit } from '@cornerstonejs/tools';

   toolsInit({
     computeWorker: {
       createWorker: () =>
         new Worker(new URL('./compute.worker', import.meta.url), {
           type: 'module',
         }),
     },
   });
   ```

   The worker starts on the first request. The tools can call the factory again
   after the worker has been idle.

5. **Lazy loading.** Load the page with the viewport lazily, with `loadComponent` in
   its route. Cornerstone3D is larger than the budget that Angular sets for the first
   bundle of a new application, and the production build stops at that budget.

If you use an add-on, check its [worker](#workers) too.

In an application with zone.js, call Cornerstone3D outside the zone. Otherwise each
move of the mouse and each image that arrives starts a change detection.

## webpack and Rspack

Webpack 5 and Rspack find the worker entries and WebAssembly files of the
image loader, tools and [add-ons](#add-ons) automatically. You can remove
`resolve.fallback` entries for `fs` and `path` added solely for the image decoders.

## Add-ons

These packages need no setting of their own in Vite, Next.js, webpack and Rspack. For
Angular, see [workers](#workers).

### PolySeg

PolySeg converts a segmentation between a labelmap, contours and a surface:

```bash
npm install @cornerstonejs/polymorphic-segmentation@beta
```

```js
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
import { init } from '@cornerstonejs/tools';

init({ addons: { polySeg } });
```

A viewport that asks for a representation that the segmentation does not have now gets
it. The worker loads the WebAssembly file at the first conversion. If the browser
cannot run WebAssembly SIMD, PolySeg uses the same algorithm without it.

### Labelmap interpolation

This package fills the gap between two drawn slices of a segment. See
[its README](https://github.com/cornerstonejs/cornerstone3D/tree/main/packages/labelmap-interpolation#readme).

```bash
npm install @cornerstonejs/labelmap-interpolation@beta
```

At the first call it downloads its ITK files from a public CDN. To serve them yourself,
copy the folder `dist/pipelines` of `@itk-wasm/morphological-contour-interpolation` to
your public files, and pass its absolute URL as `configuration.pipelinesBaseUrl` to
`interpolate`.

## Workers

Cornerstone3D has four workers. Each has a name in the
[worker manager](../concepts/cornerstone-core/web-worker.md):

| Name               | Does                                                                                      | File                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `dicomImageLoader` | Decodes images                                                                            | `@cornerstonejs/dicom-image-loader/dist/esm/decodeImageFrameWorker.js`          |
| `compute`          | Segment statistics, the largest diameter of a segment, metabolic statistics, contour sets | `@cornerstonejs/tools/workers/compute`                                          |
| `polySeg`          | Conversions of [PolySeg](#polyseg)                                                        | `@cornerstonejs/polymorphic-segmentation/dist/esm/workers/polySegConverters.js` |
| `interpolation`    | [Labelmap interpolation](#labelmap-interpolation)                                         | `@cornerstonejs/labelmap-interpolation/dist/esm/workers/interpolationWorker.js` |

A build can succeed without one of them. The first task then fails with `Worker failed`,
and the network panel shows a 404 for the file. Without `compute`, for example, the images
and the brush work, but `getStatistics` rejects.

For the decode and compute workers, follow the [Angular example](#angular)
if your bundler needs an entry point in the application. With a bundler
that resolves package workers, keep the default factories.

For an add-on whose worker is missing, import its worker file from an application
worker and register that worker under the name in the table with
`getWebWorkerManager().registerWorker` before the first task.

The worker of PolySeg looks for its WebAssembly file at `generated/ICRPolySeg.wasm` next
to itself. If your bundler does not put it there, copy it from
`@cornerstonejs/polyseg-wasm/dist/esm/generated`.

## Codec WASM location

The image loader has five decoders that need a WebAssembly file each. Whether you have
to do something for them depends on the bundler:

| Bundler                     | The files of the decoders                                     |
| --------------------------- | ------------------------------------------------------------- |
| Vite, webpack 5, Rspack     | Found and copied into the build. Nothing to do                |
| Turbopack (Next.js)         | Found and copied into the build. Nothing to do                |
| esbuild, and so **Angular** | Not found. Copy them, and pass their folder as `wasmBasePath` |

When a file is not found, many servers answer with the page of the application. The console then shows:

```
CompileError: WebAssembly.instantiate(): expected magic word 00 61 73 6d, found 3c 21 64 6f
```

(`3c 21 64 6f` is `<!do` — the decoder received `index.html` instead of a binary.)

To serve the files yourself, name their folder with `wasmBasePath`:

```js
import { init as dicomImageLoaderInit } from '@cornerstonejs/dicom-image-loader';

dicomImageLoaderInit({
  wasmBasePath: '/assets/cs-wasm/',
});
```

Do this when your bundler does not find the files, or when you want to serve them from a place of your own, such as a CDN.

There is one folder for all codecs. The directory must contain these binaries under their published names, without subfolders. Copy them at build time out of the `dist` directory of each codec package. If one is missing, only the images of its codec fail:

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

## Core's WebAssembly module and a Content-Security-Policy

Core contains a 3.4 KB WebAssembly SIMD module that speeds up slice sampling on the CPU, which the default plane path uses. It is embedded in the JavaScript, so there is no file to copy and `wasmBasePath` plays no part. Under a Content-Security-Policy, add `'wasm-unsafe-eval'` to `script-src`; it allows WebAssembly only, not JavaScript `eval`. Without it, or in a browser without WebAssembly SIMD (Safari before 16.4), the same pictures come from the JavaScript path, which can be slower, and the browser records one CSP violation. The module reserves 640 KiB of memory on first use.

## The Node modules `fs` and `path`

The decoders mark these modules as unavailable in browser bundles. When
upgrading an application, remove any aliases or empty packages added only
for the decoders. If the build still reports a missing Node module, check
the lockfile for overrides that pin an older decoder.
