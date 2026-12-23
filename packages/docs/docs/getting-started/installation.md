---
id: installation
title: Installation
summary: Instructions for installing Cornerstone3D packages using npm, yarn, or pnpm, including core, tools, and image loader packages
---

# Installation

For segmentation conversion, install `@cornerstonejs/polymorphic-segmentation`
and register it as a [tools add-on](./vue-angular-react-vite.md#polyseg).
The add-on includes `@cornerstonejs/polyseg-wasm`. Only install the latter
directly if your own code calls its low-level converters.

## NPM

You can install `Cornerstone3D`, `Cornerstone3DTools` and the image loaders using [npm](https://www.npmjs.com/).
Install only the loaders that you need:

```bash
npm install @cornerstonejs/core
npm install @cornerstonejs/tools
npm install @cornerstonejs/dicom-image-loader
npm install @cornerstonejs/nifti-volume-loader

# Optional segmentation converters, including their WebAssembly runtime
npm install @cornerstonejs/polymorphic-segmentation
```

## YARN

If you are using [Yarn](https://yarnpkg.com/), you can install the packages by running:

```bash
yarn add @cornerstonejs/core
yarn add @cornerstonejs/tools
yarn add @cornerstonejs/dicom-image-loader
yarn add @cornerstonejs/nifti-volume-loader

# Optional segmentation converters, including their WebAssembly runtime
yarn add @cornerstonejs/polymorphic-segmentation
```

## PNPM

If `pnpm` is not already available in your environment, enable Corepack first:

```bash
corepack enable
```

Then install the packages by running:

```bash
pnpm add @cornerstonejs/core
pnpm add @cornerstonejs/tools
pnpm add @cornerstonejs/dicom-image-loader
pnpm add @cornerstonejs/nifti-volume-loader

# Optional segmentation converters, including their WebAssembly runtime
pnpm add @cornerstonejs/polymorphic-segmentation
```
