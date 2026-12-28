---
id: intro
title: Set Up a Project
summary: Create a small Vite project with the Cornerstone3D packages from npm, in which the final code of every tutorial runs as it is
---

# Set Up a Project

Every tutorial ends with its final code, a complete `src/main.js`. This page
makes the project in which that code runs: a web page with one `<div>`, the
packages from npm, and [Vite](https://vite.dev) as the bundler.

You need Node.js 20.19 or later in version 20, or 22.12 or later. For another
bundler or a framework, see
[React, Vue, Angular, Next.js and bundlers](../getting-started/vue-angular-react-vite.md).

## 1. Create the project

```bash
npm create vite@latest my-viewer -- --template vanilla
cd my-viewer
npm install @cornerstonejs/core@beta @cornerstonejs/metadata@beta @cornerstonejs/tools@beta @cornerstonejs/dicom-image-loader@beta
```

[Installation](../getting-started/installation.md) says what each package is for,
and why `@beta` is there.

## 2. Configure the development server

Vite bundles each dependency before its development server serves it. The DICOM
image loader needs the original paths to its worker and decoders. Exclude the
loader and include the CommonJS dependencies. Include `@cornerstonejs/metadata`
explicitly so core and the loader use the same pre-bundled module even when
the application imports `displaySetRegistry` from core.

```js title="vite.config.js"
import { defineConfig } from 'vite';

const loader = '@cornerstonejs/dicom-image-loader';
const vtk = '@cornerstonejs/tools > @kitware/vtk.js';

export default defineConfig({
  optimizeDeps: {
    exclude: [loader],
    include: [
      '@cornerstonejs/metadata',
      `${loader} > dicom-parser`,
      `${loader} > @cornerstonejs/codec-charls/decodewasmjs`,
      `${loader} > @cornerstonejs/codec-libjpeg-turbo-8bit/decodewasmjs`,
      `${loader} > @cornerstonejs/codec-openjpeg/decodewasmjs`,
      `${loader} > @cornerstonejs/codec-openjph/wasmjs`,
      `${vtk} > fast-deep-equal`,
      `${vtk} > seedrandom`,
    ],
  },
});
```

A production build needs no setting.

## 3. Write the page

```html title="index.html"
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>My viewer</title>
  </head>
  <body>
    <div id="content"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
```

## 4. Start it

```bash
npm run dev
```

Open http://localhost:5173. The page is empty until you put the final code of a
tutorial into `src/main.js`.

Begin with [Load Images](./load-images.md). The other tutorials use the file
`src/createImageIds.js` that you write there.

## Look at a running example first

Each [live example](/docs/examples) runs in the browser without any set-up. To run
or change one on your computer, see [Examples](./examples.md).
