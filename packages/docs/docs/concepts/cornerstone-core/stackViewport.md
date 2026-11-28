---
id: stackViewport
title: Stacks in a Planar Viewport
summary: Cornerstone3D 6.0 has no stack viewport class. A planar viewport shows a stack of 2D images in stack mode, with scrolling, pan, zoom and the appearance of each image
---

# Stacks in a Planar Viewport

Cornerstone3D 6.0 has no stack viewport class. A planar viewport
(`ViewportType.PLANAR`) draws the images of a display set when the mount names
no orientation (or `ACQUISITION`), and `viewport.getCurrentMode()` says
`'stack'`. There is no mode to choose: asked for another plane, for a slab or
with `await viewport.ensureVolume()`, the viewport moves to the volume of the
images in place. See [Planar viewport](./viewports.md#planar-viewport).

For an upgrade from the stack viewport of 5.x, see the
[6.0 migration guide](../../migration-guides/6x/index.md).
