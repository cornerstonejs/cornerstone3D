---
id: stackViewport
title: Stacks in a Planar Viewport
summary: Cornerstone3D 6.0 has no stack viewport class. A planar viewport shows the images of a series in their acquisition plane, with scrolling, pan, zoom and the appearance of each image
---

# Stacks in a Planar Viewport

Cornerstone3D 6.0 has no stack viewport class. A planar viewport
(`ViewportType.PLANAR`) shows the images of a display set in their
acquisition plane when the mount names no orientation (or `ACQUISITION`).
There is nothing to choose: asked for a reformat or a slab, the same
viewport cuts the slice from the volume of the images, in place. See
[Planar viewport](./viewports.md#planar-viewport).

For an upgrade from the stack viewport of 5.x, see the
[6.0 migration guide](../../migration-guides/6x/index.md).
