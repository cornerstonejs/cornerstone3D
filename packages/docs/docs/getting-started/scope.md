---
id: scope
title: Scope of Project
summary: Definition of what Cornerstone3D does and doesn't cover, including rendering capabilities, browser support, and the structure of the monorepo
---

# Scope of Project

## Scope

`Cornerstone3D` is a javascript library that enables 3D rendering of medical images
using purely web standards. The library employs WebGL for GPU accelerated rendering
whenever possible. `Cornerstone3DTools` is a peer library to `Cornerstone3D` and
contains a number of manipulation, annotation and segmentation tools that are used to interact with
the images.

The core package renders and caches images. It does not load them and does not parse DICOM.
Loaders and metadata providers are registered with it, with `imageLoader.registerImageLoader`,
`volumeLoader.registerVolumeLoader` and `metaData.addProvider`.

For DICOM, `@cornerstonejs/dicom-image-loader` and `@cornerstonejs/metadata` register everything
that is needed. [Load Images](../tutorials/load-images.md) shows the way from a server or a file to the
picture.

`Cornerstone3D` is a library, not an application. The study list, the layout and the menus are yours.
For a complete viewer, see [OHIF](https://ohif.org/).

## Typescript

Since all libraries in the `Cornerstone3D` monorepo are written in Typescript, they provide
a type-safe API. This means that you can use the library in a TypeScript environment
and using type information, you can be assured that the parameters being passed to any method
match what is expected.

## Browser Support

`Cornerstone3D` runs in current versions of Chrome, Edge, Firefox and Safari, also on phones and tablets.
It draws with WebGL 2.

Without WebGL, or after the browser took it away, planar viewports draw the same pictures on a 2D canvas:
the acquired images, every reformat, fusion and masks. A 3D viewport needs WebGL 2. See
[Rendering fallbacks](../migration-guides/6x/for-humans/2-planar-viewport.md#rendering-fallbacks).

The page [/debug](pathname:///debug) checks what a device can do.

## Monorepo hierarchy

`Cornerstone3D` is a monorepo that contains the following packages:

- `/packages/core`: The core library responsible for rendering and caching images and volumes.
- `/packages/tools`: The tool library for manipulation, annotation and segmentation rendering and tools.
- `/packages/dicomImageLoader`: The image loader for `wadors` and `wadouri` DICOM P10 instances over HTTP.
- `/packages/nifti-volume-loader`: The image loader for 3D and 4D NIfTI files.
- `/packages/metadata`: DICOM metadata, and the rules that split a series into display sets.
- `/packages/adapters`: Reads and writes DICOM SEG, SR and RTSTRUCT.
- `/packages/polymorphic-segmentation`: Converts between labelmaps, contours and surfaces.
- `/packages/labelmap-interpolation`: Fills the gap between two drawn slices of a segment.
- `/packages/ai`: Runs ONNX models such as SAM in the browser.
- `/packages/polyseg-wasm`: The WebAssembly converters of `polymorphic-segmentation`.
- `/packages/utils`: Helpers that the other packages share.
- `/packages/codemods`: Rewrites an application for a new version.
- `/packages/docs`: Documentation for all the packages including guides, examples, and API reference.
