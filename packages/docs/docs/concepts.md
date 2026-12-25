---
id: concepts
title: Core Concepts
summary: How the parts of Cornerstone3D fit together - image ids and metadata, display sets, rendering engine, viewports, tools, segmentations and synchronizers - with a link to the page of each
---

# Core Concepts

A viewer built with Cornerstone3D has these parts:

1. **Images.** Each image has an [image id](./concepts/cornerstone-core/imageId.md) that
   says where it is, and [metadata](./concepts/cornerstone-metadata/index.md) such as its
   size and position. An [image loader](./concepts/cornerstone-core/imageLoader.md)
   fetches and decodes the pixels, and the [cache](./concepts/cornerstone-core/cahce.md)
   keeps them.
2. **Display sets.** A [display set](./concepts/cornerstone-metadata/display-sets.md)
   is a list of images that belong together, registered once under an id.
3. **Rendering engine and viewports.** A
   [rendering engine](./concepts/cornerstone-core/renderingEngine.md) draws one or more
   [viewports](./concepts/cornerstone-core/viewports.md), each in an element of the page.
   A viewport shows display sets by their id. The planar viewport makes the
   [volume](./concepts/cornerstone-core/volumes.md) that another plane needs.
4. **Tools.** A [tool](./concepts/cornerstone-tools/tools.md) reacts to the mouse or to
   touch: it scrolls, measures or paints. A
   [tool group](./concepts/cornerstone-tools/toolGroups.md) says which tools a set of
   viewports has, and which button starts each one.
5. **Findings.** [Annotations](./concepts/cornerstone-tools/annotation/index.md) are
   measurements and marks.
   [Segmentations](./concepts/cornerstone-tools/segmentation/index.md) are masks,
   contours and surfaces. They are stored once, and the
   [scope](./migration-guides/6x/for-humans/5-scope.md) of a viewport decides which of
   them show in it.
6. **Links between viewports.** A
   [synchronizer](./concepts/cornerstone-tools/synchronizers.md) keeps the position, the
   zoom or the window of several viewports together.

The [tutorials](./tutorials/intro.md) build all of these step by step.
