---
id: faq
title: Frequently Asked Questions
summary: Short answers for new users of Cornerstone3D - missing pictures, servers, frameworks, memory, browsers, reports, and the difference to the earlier Cornerstone libraries
---

# Frequently Asked Questions

### Nothing shows. What do I check?

See [If nothing shows](./tutorials/load-images.md#if-nothing-shows). The most common reasons are a worker that the
bundler did not find, and a server that does not allow your page (CORS).

### How do I show images from my own server?

A DICOMweb server needs no code besides [the function of Load Images](./tutorials/load-images.md#from-a-dicomweb-server).
DICOM files on a web server work with
[`wadouri:` image ids](./tutorials/load-images.md#from-dicom-files-on-a-web-server). For everything else, write an
[image loader](./how-to-guides/custom-imageLoader.md).

### Does it work with React, Vue, Angular, Next.js?

Yes. See [what each bundler needs](./getting-started/vue-angular-react-vite.md) and
[Open and Close a Viewer](./how-to-guides/open-and-close-a-viewer.md).

### My measurements do not show after I close and open the viewer

They are still in memory, but their tool has no mode in the new tool group.
[Set the tool passive](./concepts/cornerstone-tools/tools.md#tool-modes). A reload of the page removes them, so
[save them](./concepts/cornerstone-tools/annotation/annotationManager.md) before.

### The segment statistics fail, but the images show

Your bundler did not find the `compute` worker. See [Workers](./getting-started/vue-angular-react-vite.md#workers).

### Do I need special headers for SharedArrayBuffer?

No. Cornerstone3D does not use it.

### Do I need a graphics card?

Not for 2D views, reformats, fusion and masks. A 3D viewport needs WebGL 2. See
[Browser Support](./getting-started/scope.md#browser-support).

### How do I save what the user drew?

As DICOM, with the adapters package: [segmentations](./how-to-guides/save-and-load-a-segmentation.md),
[contours](./how-to-guides/save-and-load-contours.md) and [measurements](./how-to-guides/save-and-load-measurements.md).
To keep annotations as plain data, see
[Save and restore measurements](./concepts/cornerstone-tools/annotation/annotationManager.md).

### What is the difference to Cornerstone (legacy)?

Cornerstone (legacy) shows 2D images only. Cornerstone3D shows volumes in every plane and in 3D. Its viewports share
the image data, so a layout with ten viewports works. See [Legacy to 3D](./migration-guides/legacy-to-3d.md).

### How do I upgrade from 5.x to 6.0?

Follow the [upgrade guide](./migration-guides/6x/index.md). Codemods do a part of the work.
