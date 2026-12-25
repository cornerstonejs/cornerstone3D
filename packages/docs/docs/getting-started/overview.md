---
id: overview
title: Overview
summary: Introduction to Cornerstone3D library and its capabilities for medical image visualization, including rendering, manipulation, annotation, and segmentation features
---

import Link from '@docusaurus/Link';

# Overview

`Cornerstone3D` is a lightweight Javascript library for visualization of medical images in modern web browsers that support the HTML5 canvas element.
Using `@cornerstonejs/core` and its accompanying libraries such as `@cornerstonejs/tools`, you can achieve a wide range of imaging tasks.

<br/>

<Link target={"_blank"} to="/live-examples/petCt.html">
    <button id="open-ptct-button">
        Open PT/CT Demo
    </button>
</Link>

<br/>
<br/>

<Link target={"_blank"} to="/live-examples/local.html">
    <button id="open-ptct-button">
        Open Local DICOM Demo
    </button>
</Link>

## Features

### Rendering

With the `Cornerstone3D` rendering engine and its planar viewport (for a stack of images or a volume) and 3D viewport, you can:

- Render all transfer syntaxes including various compressed formats such as JPEG2000, JPEG Lossless
- Stream the slices of a volume and view them in real-time as they are being loaded
- View the same volume in different orientations such as axial, sagittal, and coronal without having to re-load the entire volume again (minimum memory footprint)
- View oblique slices in a volume
- Render different blends of the same volume (e.g. MIP (maximum intensity projection) and average intensity projection)
- Fuse and overlay multiple images such as PET/CT fusion
- Render color images and render them as a volume
- Fall back to CPU rendering when GPU rendering is not available
- Change calibration of the images by modifying the metadata for the viewport (e.g. pixel spacing)

### Manipulation

`Cornerstone3DTools` enables the following features:

- Zoom in and out of the image using mouse bindings
- Pan the image in any direction
- Scroll through the image in any orientation even in oblique slices
- Change the window level of the image

![](../assets/overview-manipulation.gif)

### Annotation

`Cornerstone3DTools` also enables annotating images using tools. All annotations are
rendered as SVG elements which ensures that they are displayed at the best possible quality
in any monitor resolution. Annotations in `Cornerstone3DTools` are stored
in the actual physical space of the image which lets you render/modify the same annotations in multiple viewports.
In addition, you can:

- Activate certain tools on certain viewports with ToolGroups (e.g., on scroll activate slice scrolling on CT Axial viewport but volume rotation for PT MIP viewport)
- Measure distances between two points using the Length tool
- Measure length and width using bidirectional line tools
- Calculate statistics such as mean, standard deviation of a region of interest using Rectangle/Elliptical ROI Tool
- Use crosshairs to find corresponding points in images of different viewports and navigate slices using reference lines
- Assign different tools to be activated while holding a specific modifier key (e.g. shift, ctrl, alt)
- Create your own custom tools

![](../assets/overview-annotation.gif)

### Segmentation

`Cornerstone3D` supports rendering segmentations of images as labelmaps in all viewports including stack, volume, and 3D.
You can:

- Render segmentations as labelmaps in the viewports (e.g. segmentation of CT lung)
- Convert the label maps to surfaces in the 3D viewport and apply the same color.
- View segmentations in any orientation (e.g. axial, sagittal, coronal) even in oblique slices
- Change labelmap configuration (e.g. color, opacity, outline rendering, outline thickness etc.)
- Edit/draw a segment in 3D Axial, Sagittal, Coronal with brushes and with scissor tools such as Rectangle, Ellipse scissors
- Change segments from your own code, for example with the result of a model, and let the user accept or reject it first
- Undo and redo strokes, predictions, contours and measurements in the order in which the user made them
- Apply a certain threshold to a labelmap for the region of interest

### Synchronization

`Cornerstone3D` links viewports with [synchronizers](../concepts/cornerstone-tools/synchronizers.md): the
position in space, the slice, zoom and pan, the slab thickness, or the window. You can write your own.

### Video, slides and waveforms

Besides CT, MR and PET, there are viewports for DICOM video, whole slide images and ECG.

### Reading and writing DICOM

The adapters package reads and writes segmentations (SEG), measurements (SR) and structure sets (RTSTRUCT).

## Start here

1. [Install the packages](./installation.md).
2. [Set up a project](../tutorials/intro.md), and [load images](../tutorials/load-images.md).
3. Follow the [tutorials](/docs/category/tutorials): planes, tools, measurements, segmentation.
4. In React, Vue, Angular or Next.js, read [what your bundler needs](./vue-angular-react-vite.md) and how to
   [open and close a viewer](../how-to-guides/open-and-close-a-viewer.md).

Coming from 5.x? Read the [upgrade guide](../migration-guides/6x/index.md).

## About this documentation

Our documentation can be broken down into the following sections:

- [**Getting Started**](/docs/category/getting-started): covers the scope of the project, related libraries and other relevant information, and installation instructions
- [**Tutorials**](/docs/category/tutorials): provides a series of tutorials for different tasks such as rendering, tools, segmentation
- [**How-to-Guides**](/docs/category/how-to-guides): guides for tasks of an application, such as closing a viewer, saving a segmentation or writing a loader
- [**Concepts**](/docs/category/concepts): explains an in-depth look at various technical concepts that are used in the library
- [**Contributing**](/docs/category/contributing/): explains how to contribute to the project and how to report bugs
- [**Migration Guides**](../migration-guides/6x/index.md): how to upgrade an application to 6.0, and the guides of earlier versions
- [**FAQ**](/docs/faq): provides answers to frequently asked questions
- [**Help**](/docs/help): provides information of how to get help with the library
- [**Examples**](/docs/examples): Displays the live examples of the library
- [**API Reference**](/docs/api/core): provides a detailed description of the API and how to use each function

If a page is no longer up-to-date, you can author a PR to update it by modifying
the files in `/packages/docs/docs/*.md`. Read more on how to contribute [here](../contribute/pull-request.md).
