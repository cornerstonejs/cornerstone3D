---
id: installation
title: Installation
summary: Which Cornerstone3D packages there are, what each one is for, and how to install the 6.0 beta or the released version with npm, Yarn or pnpm
---

# Installation

To show DICOM images with tools, install four packages:

```bash
npm install @cornerstonejs/core@beta @cornerstonejs/metadata@beta @cornerstonejs/tools@beta @cornerstonejs/dicom-image-loader@beta
```

:::note 6.0 is a beta
`@beta` gives the newest beta of 6.0, which this documentation describes. Without a
tag, npm gives the latest release, 5.x.
:::

**Give all `@cornerstonejs` packages one version**, and upgrade them together. Each
package asks for exactly the same version of the others. npm can write a range such as
`^6.0.0-beta.35` into `package.json`, so keep the lockfile, or use `--save-exact`.

Then [set up a project](../tutorials/intro.md), or read what
[your framework and bundler](./vue-angular-react-vite.md) need.

## The packages

| Package                                   | What it is for                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@cornerstonejs/core`                     | Viewports, volumes, the cache                                                                             |
| `@cornerstonejs/metadata`                 | DICOM metadata and display sets. All packages and your application share one copy, so install it yourself |
| `@cornerstonejs/tools`                    | Zoom, window level, measurements, segmentation                                                            |
| `@cornerstonejs/dicom-image-loader`       | Loads and decodes DICOM images, from DICOMweb, a web server or files of the user                          |
| `@cornerstonejs/nifti-volume-loader`      | Loads NIfTI files                                                                                         |
| `@cornerstonejs/adapters`                 | Reads and writes DICOM SEG, SR and RTSTRUCT                                                               |
| `@cornerstonejs/polymorphic-segmentation` | [Add-on](./vue-angular-react-vite.md#polyseg): converts between labelmaps, contours and surfaces          |
| `@cornerstonejs/labelmap-interpolation`   | [Add-on](./vue-angular-react-vite.md#labelmap-interpolation): fills the gap between two drawn slices      |
| `@cornerstonejs/ai`                       | Runs ONNX models such as SAM in the browser                                                               |
| `@cornerstonejs/codemods`                 | [Rewrites a 5.x application](../migration-guides/6x/for-agents/index.md) for 6.0                          |

`@cornerstonejs/utils` and `@cornerstonejs/polyseg-wasm` come with the others. Install
`polyseg-wasm` only if your own code calls its converters.

The packages are ES modules with TypeScript types. For TypeScript, set
`"moduleResolution": "bundler"`.

## Yarn

```bash
yarn add @cornerstonejs/core@beta @cornerstonejs/metadata@beta @cornerstonejs/tools@beta @cornerstonejs/dicom-image-loader@beta

# Peer dependencies of @cornerstonejs/metadata, which Yarn does not install
yarn add @dcmjs-org/core @dcmjs-org/legacy
```

Yarn 1 also warns about peers that are already installed through the packages. You can
ignore these warnings.

## pnpm

```bash
pnpm add @cornerstonejs/core@beta @cornerstonejs/metadata@beta @cornerstonejs/tools@beta @cornerstonejs/dicom-image-loader@beta
```

A new pnpm leaves out versions that are less than a day old, so `@beta` can give an older
beta. With the adapters it also stops at a script of `core-js-pure`, which only prints a
message. These settings solve both:

```yaml title="pnpm-workspace.yaml"
minimumReleaseAgeExclude:
  - '@cornerstonejs/*'
allowBuilds:
  core-js-pure: false
```

## In Node.js

The packages can be imported in Node.js without a browser, for example by a server that
renders the page of your application. A viewport needs a browser.
