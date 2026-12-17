---
id: volumeViewport
title: Volumes in a Planar Viewport
summary: Cornerstone3D 6.0 has no volume viewport class. A planar viewport shows a slice of a volume in volume mode, with MPR in any orientation, oblique reformatting and slabs
---

# Volumes in a Planar Viewport

Cornerstone3D 6.0 has no volume viewport class. A planar viewport
(`ViewportType.PLANAR`) draws a cut of the volume of a display set when the
mount, or `defaultOptions`, names an orientation other than `ACQUISITION`
(`AXIAL`, `SAGITTAL`, `CORONAL`, a reformat name or view vectors). There is
no mode to choose. In the plane of its images the viewport decides by itself
whether it draws the images or their volume, and the picture is the same, so
there is nothing to call for a volume there. A volume in 3D is shown by a 3D viewport
(`ViewportType.VOLUME_3D`). See [Planar viewport](./viewports.md#planar-viewport)
and [3D Viewport](./viewports.md#3d-viewport).

For an upgrade from the volume viewport of 5.x, see the
[6.0 migration guide](../../migration-guides/6x/index.md).
