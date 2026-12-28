---
id: related-libraries
title: Related Libraries
summary: Overview of libraries related to Cornerstone3D, including its history, relationship to vtk.js for 3D rendering, and integration with the OHIF Viewer
---

# Related Libraries

In this section we will explain various libraries that are related to `Cornerstone3D`.

## History

`Cornerstone3D` follows two earlier projects.
[`cornerstone-core`](https://github.com/cornerstonejs/cornerstone) and
[`cornerstone-tools`](https://github.com/cornerstonejs/cornerstoneTools), from 2014, show 2D images. To
move an application from them, see [Legacy to 3D](../migration-guides/legacy-to-3d.md).
[`react-vtkjs-viewport`](https://github.com/OHIF/react-vtkjs-viewport) was our first step to 3D
rendering in React. `Cornerstone3D` replaces both, without a tie to a framework, and with one shared
copy of the image data for all viewports.

## Libraries

### vtk.js

[`vtk.js`](https://github.com/kitware/vtk-js) is an open-source JavaScript library for 3D computer graphics
and scientific visualization. `Cornerstone3D` uses it to draw with WebGL. The tools and the annotations are
those of `@cornerstonejs/tools`.

### dcmjs

[`dcmjs`](https://github.com/dcmjs-org/dcmjs) reads and writes DICOM in JavaScript. The metadata and adapters
packages use it, under the names `@dcmjs-org/*`.

### OHIF Viewer

[Open Health Imaging Foundation (OHIF)](https://ohif.org/) image viewer is an open source image viewer
that is being used in academic and commercial projects such as [The Cancer Imaging Archive (TCIA)](https://www.cancerimagingarchive.net/) and [NCI Imaging Data Commons](https://datacommons.cancer.gov/repository/imaging-data-commons).
It is an extensible web imaging
platform with zero footprint and installation required. It uses the libraries of `Cornerstone3D` for its images, annotations and segmentations.
